import { createClient } from "@libsql/client/web";
import type { Client, InValue, Row } from "@libsql/client/web";

import type {
  AccountRow,
  DraftInput,
  DraftRow,
  Env,
  LabelColor,
  LabelRow,
  Mailbox,
  MailStore,
  MessageFullRow,
  MessageSummaryRow,
  ReceivedDetail,
  SentInput,
} from "./types";

/**
 * The server-side mail tables. Unlike the old IndexedDB model, these rows are
 * owned by a user: every read and write filters through
 * `mail_accounts.user_id`, so one user can never observe another user's mail.
 *
 * `mail_messages` is unique on `(account_id, resend_email_id)` rather than on
 * the provider id alone. One received email can name several recipients, and
 * two different users may both own a matching address; each user therefore
 * gets their own copy.
 */
export const MAIL_SCHEMA: string[] = [
  `CREATE TABLE IF NOT EXISTS mail_accounts (
     id         INTEGER PRIMARY KEY AUTOINCREMENT,
     user_id    INTEGER NOT NULL,
     address    TEXT NOT NULL,
     name       TEXT NOT NULL,
     created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
   )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS mail_accounts_address
     ON mail_accounts(address)`,
  `CREATE INDEX IF NOT EXISTS mail_accounts_user ON mail_accounts(user_id)`,

  `CREATE TABLE IF NOT EXISTS mail_messages (
     id              INTEGER PRIMARY KEY AUTOINCREMENT,
     account_id      INTEGER NOT NULL REFERENCES mail_accounts(id) ON DELETE CASCADE,
     resend_email_id TEXT NOT NULL,
     from_address    TEXT NOT NULL,
     to_address      TEXT NOT NULL,
     recipients      TEXT NOT NULL DEFAULT '[]',
     cc              TEXT,
     bcc             TEXT,
     subject         TEXT,
     body_text       TEXT,
     body_html       TEXT,
     message_id      TEXT,
     headers         TEXT,
     received_at     TEXT NOT NULL,
     is_read         INTEGER NOT NULL DEFAULT 0,
     is_starred      INTEGER NOT NULL DEFAULT 0,
     mailbox         TEXT NOT NULL DEFAULT 'inbox'
   )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS mail_messages_account_resend
     ON mail_messages(account_id, resend_email_id)`,
  `CREATE INDEX IF NOT EXISTS mail_messages_account_received
     ON mail_messages(account_id, received_at DESC)`,

  `CREATE TABLE IF NOT EXISTS mail_attachments (
     id                   INTEGER PRIMARY KEY AUTOINCREMENT,
     resend_attachment_id TEXT NOT NULL,
     message_id           INTEGER NOT NULL REFERENCES mail_messages(id) ON DELETE CASCADE,
     filename             TEXT NOT NULL,
     content_type         TEXT,
     content_disposition  TEXT,
     content_id           TEXT,
     size                 INTEGER
   )`,
  `CREATE INDEX IF NOT EXISTS mail_attachments_message
     ON mail_attachments(message_id)`,

  `CREATE TABLE IF NOT EXISTS mail_deleted_messages (
     account_id      INTEGER NOT NULL,
     resend_email_id TEXT NOT NULL,
     deleted_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
     PRIMARY KEY (account_id, resend_email_id)
   )`,

  `CREATE TABLE IF NOT EXISTS mail_labels (
     id         INTEGER PRIMARY KEY AUTOINCREMENT,
     user_id    INTEGER NOT NULL,
     name       TEXT NOT NULL,
     color      TEXT NOT NULL DEFAULT 'grey',
     created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
   )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS mail_labels_user_name
     ON mail_labels(user_id, name COLLATE NOCASE)`,

  `CREATE TABLE IF NOT EXISTS mail_message_labels (
     message_id INTEGER NOT NULL REFERENCES mail_messages(id) ON DELETE CASCADE,
     label_id   INTEGER NOT NULL REFERENCES mail_labels(id) ON DELETE CASCADE,
     PRIMARY KEY (message_id, label_id)
   )`,

  `CREATE TABLE IF NOT EXISTS mail_user_state (
     user_id       INTEGER PRIMARY KEY,
     labels_seeded INTEGER NOT NULL DEFAULT 0
   )`,

  `CREATE TABLE IF NOT EXISTS mail_drafts (
     id         INTEGER PRIMARY KEY AUTOINCREMENT,
     user_id    INTEGER NOT NULL,
     account_id INTEGER NOT NULL,
     to_address TEXT NOT NULL DEFAULT '',
     subject    TEXT NOT NULL DEFAULT '',
     body_text  TEXT NOT NULL DEFAULT '',
     updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
   )`,
  `CREATE INDEX IF NOT EXISTS mail_drafts_user ON mail_drafts(user_id, updated_at DESC)`,
];

const DEFAULT_LABELS: { name: string; color: LabelColor }[] = [
  { name: "Clients", color: "purple" },
  { name: "Receipts", color: "blue" },
  { name: "Newsletters", color: "green" },
  { name: "Personal", color: "yellow" },
];

const LABEL_COLORS: readonly LabelColor[] = [
  "purple",
  "blue",
  "green",
  "yellow",
  "pink",
  "grey",
];

export function isLabelColor(value: unknown): value is LabelColor {
  return typeof value === "string" && (LABEL_COLORS as readonly string[]).includes(value);
}

/** Add a column only when it is absent, for databases created before it. */
async function ensureColumn(
  client: Client,
  column: string,
  definition: string,
): Promise<void> {
  const info = await client.execute("SELECT name FROM pragma_table_info('mail_messages')");
  const exists = info.rows.some((row) => String(row["name"]) === column);
  if (!exists) {
    await client.execute(`ALTER TABLE mail_messages ADD COLUMN ${column} ${definition}`);
  }
}

const MESSAGE_SUMMARY_COLUMNS = `
  m.id, m.account_id, m.from_address, m.to_address, m.subject, m.received_at, m.is_read,
  m.is_starred, m.mailbox,
  EXISTS (SELECT 1 FROM mail_attachments a WHERE a.message_id = m.id) AS has_attachments,
  (SELECT GROUP_CONCAT(ml.label_id) FROM mail_message_labels ml
     WHERE ml.message_id = m.id) AS label_ids`;

/** A store backed by the configured Turso database. */
export function createMailStore(env: Env): MailStore {
  return createMailStoreFromClient(
    createClient({ url: env.tursoUrl, authToken: env.tursoToken }),
  );
}

/** A store over an existing client. Used by the tests with in-memory SQLite. */
export function createMailStoreFromClient(client: Client): MailStore {
  let schemaReady: Promise<void> | null = null;

  function ensureSchema(): Promise<void> {
    if (schemaReady === null) {
      schemaReady = (async () => {
        for (const statement of MAIL_SCHEMA) {
          await client.execute(statement);
        }
        // Columns added after the first release: SQLite has no
        // `ADD COLUMN IF NOT EXISTS`, so add them only when missing.
        await ensureColumn(client, "is_starred", "INTEGER NOT NULL DEFAULT 0");
        await ensureColumn(client, "mailbox", "TEXT NOT NULL DEFAULT 'inbox'");
      })().catch((error: unknown) => {
        // Let the next request retry a transient failure.
        schemaReady = null;
        throw error;
      });
    }
    return schemaReady;
  }

  async function ownedAccount(userId: number, id: number): Promise<AccountRow | null> {
    const result = await client.execute({
      sql: `SELECT id, address, name, created_at FROM mail_accounts
            WHERE id = ? AND user_id = ?`,
      args: [id, userId],
    });
    return result.rows.length > 0 ? mapAccount(result.rows[0]) : null;
  }

  async function ownedMessageId(userId: number, id: number): Promise<boolean> {
    const result = await client.execute({
      sql: `SELECT 1 FROM mail_messages m
            JOIN mail_accounts a ON a.id = m.account_id
            WHERE m.id = ? AND a.user_id = ?`,
      args: [id, userId],
    });
    return result.rows.length > 0;
  }

  async function ownedLabelId(userId: number, id: number): Promise<boolean> {
    const result = await client.execute({
      sql: "SELECT 1 FROM mail_labels WHERE id = ? AND user_id = ?",
      args: [id, userId],
    });
    return result.rows.length > 0;
  }

  async function labelIdsFor(messageIds: number[]): Promise<Map<number, number[]>> {
    const map = new Map<number, number[]>();
    if (messageIds.length === 0) return map;
    const placeholders = messageIds.map(() => "?").join(",");
    const result = await client.execute({
      sql: `SELECT message_id, label_id FROM mail_message_labels
            WHERE message_id IN (${placeholders}) ORDER BY label_id`,
      args: messageIds,
    });
    for (const row of result.rows) {
      const messageId = Number(row["message_id"]);
      const labelId = Number(row["label_id"]);
      const list = map.get(messageId);
      if (list === undefined) map.set(messageId, [labelId]);
      else list.push(labelId);
    }
    return map;
  }

  return {
    ensureSchema,

    async listAccounts(userId) {
      const result = await client.execute({
        sql: `SELECT id, address, name, created_at FROM mail_accounts
              WHERE user_id = ? ORDER BY created_at, id`,
        args: [userId],
      });
      return result.rows.map(mapAccount);
    },

    getAccount: ownedAccount,

    async getAccountByAddress(userId, address) {
      const result = await client.execute({
        sql: `SELECT id, address, name, created_at FROM mail_accounts
              WHERE user_id = ? AND address = ? COLLATE NOCASE`,
        args: [userId, address],
      });
      return result.rows.length > 0 ? mapAccount(result.rows[0]) : null;
    },

    async insertAccount(userId, address, name) {
      const result = await client.execute({
        sql: `INSERT INTO mail_accounts (user_id, address, name) VALUES (?, ?, ?)
              ON CONFLICT(address) DO NOTHING`,
        args: [userId, address, name],
      });
      if (result.rowsAffected === 0) return null;
      const account = await client.execute({
        sql: `SELECT id, address, name, created_at FROM mail_accounts
              WHERE user_id = ? AND address = ?`,
        args: [userId, address],
      });
      return account.rows.length > 0 ? mapAccount(account.rows[0]) : null;
    },

    async deleteAccount(userId, id) {
      const account = await ownedAccount(userId, id);
      if (account === null) return false;

      const messages = await client.execute({
        sql: "SELECT id FROM mail_messages WHERE account_id = ?",
        args: [id],
      });
      const ids = messages.rows.map((row) => Number(row["id"]));
      const statements: { sql: string; args: InValue[] }[] = [];
      if (ids.length > 0) {
        const placeholders = ids.map(() => "?").join(",");
        statements.push({
          sql: `DELETE FROM mail_message_labels WHERE message_id IN (${placeholders})`,
          args: ids,
        });
        statements.push({
          sql: `DELETE FROM mail_attachments WHERE message_id IN (${placeholders})`,
          args: ids,
        });
      }
      statements.push({
        sql: "DELETE FROM mail_messages WHERE account_id = ?",
        args: [id],
      });
      statements.push({
        sql: "DELETE FROM mail_deleted_messages WHERE account_id = ?",
        args: [id],
      });
      statements.push({
        sql: "DELETE FROM mail_accounts WHERE id = ? AND user_id = ?",
        args: [id, userId],
      });
      await client.batch(statements, "write");
      return true;
    },

    async listMessages(userId, accountId, mailbox = "inbox") {
      if ((await ownedAccount(userId, accountId)) === null) return [];
      const filter =
        mailbox === "starred"
          ? "m.is_starred = 1"
          : mailbox === "archive"
            ? "m.mailbox = 'archive'"
            : mailbox === "sent"
              ? "m.mailbox = 'sent'"
              : "m.mailbox = 'inbox'";
      const result = await client.execute({
        sql: `SELECT ${MESSAGE_SUMMARY_COLUMNS}
              FROM mail_messages m
              JOIN mail_accounts a ON a.id = m.account_id
              WHERE m.account_id = ? AND a.user_id = ? AND ${filter}
              ORDER BY m.received_at DESC, m.id DESC`,
        args: [accountId, userId],
      });
      return result.rows.map(mapSummary);
    },

    async getMessage(userId, id) {
      const result = await client.execute({
        sql: `SELECT m.*, a.address AS account_address,
                EXISTS (SELECT 1 FROM mail_attachments a2 WHERE a2.message_id = m.id) AS has_attachments
              FROM mail_messages m
              JOIN mail_accounts a ON a.id = m.account_id
              WHERE m.id = ? AND a.user_id = ?`,
        args: [id, userId],
      });
      if (result.rows.length === 0) return null;
      const row = result.rows[0];

      const [labels, attachments] = await Promise.all([
        labelIdsFor([id]),
        client.execute({
          sql: `SELECT resend_attachment_id, filename, content_type,
                       content_disposition, content_id, size
                FROM mail_attachments WHERE message_id = ? ORDER BY id`,
          args: [id],
        }),
      ]);

      const summary = mapSummary(row);
      return {
        ...summary,
        labelIds: labels.get(id) ?? [],
        toAddress: String(row["to_address"]),
        recipients: parseJsonArray(row["recipients"]),
        cc: nullableString(row["cc"]),
        bcc: nullableString(row["bcc"]),
        bodyText: nullableString(row["body_text"]),
        bodyHtml: nullableString(row["body_html"]),
        attachments: attachments.rows.map((attachment) => ({
          id: String(attachment["resend_attachment_id"]),
          filename: String(attachment["filename"]),
          contentType: nullableString(attachment["content_type"]),
          contentDisposition: nullableString(attachment["content_disposition"]),
          contentId: nullableString(attachment["content_id"]),
          size:
            attachment["size"] === null || attachment["size"] === undefined
              ? null
              : Number(attachment["size"]),
        })),
      } satisfies MessageFullRow;
    },

    async markRead(userId, id, read) {
      const result = await client.execute({
        sql: `UPDATE mail_messages SET is_read = ?
              WHERE id = ? AND account_id IN (
                SELECT id FROM mail_accounts WHERE user_id = ?
              )`,
        args: [read ? 1 : 0, id, userId],
      });
      return result.rowsAffected > 0;
    },

    async setStarred(userId, id, starred) {
      const result = await client.execute({
        sql: `UPDATE mail_messages SET is_starred = ?
              WHERE id = ? AND account_id IN (
                SELECT id FROM mail_accounts WHERE user_id = ?
              )`,
        args: [starred ? 1 : 0, id, userId],
      });
      return result.rowsAffected > 0;
    },

    async setArchived(userId, id, archived) {
      const result = await client.execute({
        sql: `UPDATE mail_messages SET mailbox = ?
              WHERE id = ? AND mailbox IN ('inbox', 'archive')
                AND account_id IN (
                  SELECT id FROM mail_accounts WHERE user_id = ?
                )`,
        args: [archived ? "archive" : "inbox", id, userId],
      });
      return result.rowsAffected > 0;
    },

    async deleteMessage(userId, id) {
      const result = await client.execute({
        sql: `SELECT m.id, m.account_id, m.resend_email_id
              FROM mail_messages m
              JOIN mail_accounts a ON a.id = m.account_id
              WHERE m.id = ? AND a.user_id = ?`,
        args: [id, userId],
      });
      if (result.rows.length === 0) return false;
      const row = result.rows[0];
      const accountId = Number(row["account_id"]);
      const resendEmailId = String(row["resend_email_id"]);

      await client.batch(
        [
          {
            sql: "DELETE FROM mail_message_labels WHERE message_id = ?",
            args: [id],
          },
          {
            sql: "DELETE FROM mail_attachments WHERE message_id = ?",
            args: [id],
          },
          { sql: "DELETE FROM mail_messages WHERE id = ?", args: [id] },
          {
            sql: `INSERT INTO mail_deleted_messages (account_id, resend_email_id)
                  VALUES (?, ?) ON CONFLICT(account_id, resend_email_id) DO NOTHING`,
            args: [accountId, resendEmailId],
          },
        ],
        "write",
      );
      return true;
    },

    async isKnown(accountId, resendEmailId) {
      const result = await client.execute({
        sql: `SELECT
                EXISTS (SELECT 1 FROM mail_messages
                        WHERE account_id = ? AND resend_email_id = ?) AS stored,
                EXISTS (SELECT 1 FROM mail_deleted_messages
                        WHERE account_id = ? AND resend_email_id = ?) AS deleted`,
        args: [accountId, resendEmailId, accountId, resendEmailId],
      });
      const row = result.rows[0];
      return Number(row?.["stored"] ?? 0) !== 0 || Number(row?.["deleted"] ?? 0) !== 0;
    },

    async insertMessage(userId, accountId, detail) {
      if (!validDetail(detail)) return false;
      const account = await ownedAccount(userId, accountId);
      if (account === null) return false;

      // A deleted message is never reimported, even if the caller forgot to
      // consult `isKnown` first.
      const tombstone = await client.execute({
        sql: `SELECT 1 FROM mail_deleted_messages
              WHERE account_id = ? AND resend_email_id = ?`,
        args: [accountId, detail.id],
      });
      if (tombstone.rows.length > 0) return false;

      const mapped = mapMessage(detail);
      const statements: { sql: string; args: InValue[] }[] = [
        {
          sql: `INSERT INTO mail_messages (
                  account_id, resend_email_id, from_address, to_address,
                  recipients, cc, bcc, subject, body_text, body_html,
                  message_id, headers, received_at, is_read
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
                ON CONFLICT(account_id, resend_email_id) DO NOTHING`,
          args: [
            accountId,
            detail.id,
            detail.from,
            account.address,
            JSON.stringify(detail.to),
            mapped.cc,
            mapped.bcc,
            mapped.subject,
            mapped.bodyText,
            mapped.bodyHtml,
            mapped.messageId,
            mapped.headers,
            mapped.receivedAt,
          ],
        },
      ];

      const inserted = await client.execute(statements[0]);
      if (inserted.rowsAffected === 0) return false;

      if (mapped.attachments.length > 0) {
        const message = await client.execute({
          sql: `SELECT id FROM mail_messages
                WHERE account_id = ? AND resend_email_id = ?`,
          args: [accountId, detail.id],
        });
        const messageId = Number(message.rows[0]?.["id"]);
        if (!Number.isFinite(messageId)) return false;
        const attachmentStatements = mapped.attachments.map((attachment) => ({
          sql: `INSERT INTO mail_attachments (
                  resend_attachment_id, message_id, filename, content_type,
                  content_disposition, content_id, size
                ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
          args: [
            attachment.resendAttachmentId,
            messageId,
            attachment.filename,
            attachment.contentType,
            attachment.contentDisposition,
            attachment.contentId,
            attachment.size,
          ] as InValue[],
        }));
        try {
          await client.batch(attachmentStatements, "write");
        } catch {
          // The message is stored; a failed attachment insert must not turn a
          // delivered message into a duplicate retry.
        }
      }
      return true;
    },

    async insertSent(userId, accountId, input) {
      const account = await ownedAccount(userId, accountId);
      if (account === null) return false;
      const result = await client.execute({
        sql: `INSERT INTO mail_messages (
                account_id, resend_email_id, from_address, to_address, recipients,
                subject, body_text, body_html, received_at, is_read, is_starred, mailbox
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, 'sent')
              ON CONFLICT(account_id, resend_email_id) DO NOTHING`,
        args: [
          accountId,
          input.resendEmailId,
          input.fromAddress,
          input.to.join(", "),
          JSON.stringify(input.to),
          input.subject,
          input.text ?? null,
          input.html,
          input.sentAt,
        ],
      });
      return result.rowsAffected > 0;
    },

    async listDrafts(userId) {
      const result = await client.execute({
        sql: `SELECT id, account_id, to_address, subject, body_text, updated_at
              FROM mail_drafts WHERE user_id = ?
              ORDER BY updated_at DESC, id DESC`,
        args: [userId],
      });
      return result.rows.map(mapDraft);
    },

    async saveDraft(userId, id, input) {
      if ((await ownedAccount(userId, input.accountId)) === null) return null;
      let draftId = id;
      if (draftId === null) {
        await client.execute({
          sql: `INSERT INTO mail_drafts
                  (user_id, account_id, to_address, subject, body_text, updated_at)
                VALUES (?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))`,
          args: [userId, input.accountId, input.toAddress, input.subject, input.bodyText],
        });
        const created = await client.execute("SELECT last_insert_rowid() AS id");
        draftId = Number(created.rows[0]?.["id"]);
      } else {
        await client.execute({
          sql: `UPDATE mail_drafts
                SET account_id = ?, to_address = ?, subject = ?, body_text = ?,
                    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
                WHERE id = ? AND user_id = ?`,
          args: [
            input.accountId,
            input.toAddress,
            input.subject,
            input.bodyText,
            draftId,
            userId,
          ],
        });
      }
      const row = await client.execute({
        sql: `SELECT id, account_id, to_address, subject, body_text, updated_at
              FROM mail_drafts WHERE id = ? AND user_id = ?`,
        args: [draftId, userId],
      });
      return row.rows.length > 0 ? mapDraft(row.rows[0]) : null;
    },

    async deleteDraft(userId, id) {
      const result = await client.execute({
        sql: "DELETE FROM mail_drafts WHERE id = ? AND user_id = ?",
        args: [id, userId],
      });
      return result.rowsAffected > 0;
    },

    async listLabels(userId) {
      const result = await client.execute({
        sql: `SELECT id, name, color FROM mail_labels
              WHERE user_id = ? ORDER BY id`,
        args: [userId],
      });
      return result.rows.map(mapLabel);
    },

    async ensureDefaultLabels(userId) {
      const state = await client.execute({
        sql: "SELECT labels_seeded FROM mail_user_state WHERE user_id = ?",
        args: [userId],
      });
      if (state.rows.length > 0 && Number(state.rows[0]["labels_seeded"]) !== 0) {
        return;
      }

      const statements: { sql: string; args: InValue[] }[] = DEFAULT_LABELS.map(
        (label) => ({
          sql: `INSERT INTO mail_labels (user_id, name, color) VALUES (?, ?, ?)
                ON CONFLICT DO NOTHING`,
          args: [userId, label.name, label.color],
        }),
      );
      statements.push({
        sql: `INSERT INTO mail_user_state (user_id, labels_seeded) VALUES (?, 1)
              ON CONFLICT(user_id) DO UPDATE SET labels_seeded = 1`,
        args: [userId],
      });
      await client.batch(statements, "write");
    },

    async createLabel(userId, name, color) {
      const result = await client.execute({
        sql: `INSERT INTO mail_labels (user_id, name, color) VALUES (?, ?, ?)
              ON CONFLICT DO NOTHING`,
        args: [userId, name, color],
      });
      if (result.rowsAffected === 0) return null;
      const created = await client.execute({
        sql: `SELECT id, name, color FROM mail_labels
              WHERE user_id = ? AND name = ? COLLATE NOCASE`,
        args: [userId, name],
      });
      return created.rows.length > 0 ? mapLabel(created.rows[0]) : null;
    },

    async deleteLabel(userId, id) {
      if (!(await ownedLabelId(userId, id))) return false;
      await client.batch(
        [
          { sql: "DELETE FROM mail_message_labels WHERE label_id = ?", args: [id] },
          {
            sql: "DELETE FROM mail_labels WHERE id = ? AND user_id = ?",
            args: [id, userId],
          },
        ],
        "write",
      );
      return true;
    },

    async addMessageLabel(userId, messageId, labelId) {
      if (!(await ownedMessageId(userId, messageId))) return false;
      if (!(await ownedLabelId(userId, labelId))) return false;
      await client.execute({
        sql: `INSERT INTO mail_message_labels (message_id, label_id) VALUES (?, ?)
              ON CONFLICT DO NOTHING`,
        args: [messageId, labelId],
      });
      return true;
    },

    async removeMessageLabel(userId, messageId, labelId) {
      if (!(await ownedMessageId(userId, messageId))) return false;
      if (!(await ownedLabelId(userId, labelId))) return false;
      await client.execute({
        sql: "DELETE FROM mail_message_labels WHERE message_id = ? AND label_id = ?",
        args: [messageId, labelId],
      });
      return true;
    },

    async deleteUserData(userId) {
      const messageScope = `SELECT m.id FROM mail_messages m
        JOIN mail_accounts a ON a.id = m.account_id
        WHERE a.user_id = ?`;
      const accountScope = "SELECT id FROM mail_accounts WHERE user_id = ?";
      const labelScope = "SELECT id FROM mail_labels WHERE user_id = ?";
      await client.batch(
        [
          {
            sql: `DELETE FROM mail_message_labels WHERE message_id IN (${messageScope})`,
            args: [userId],
          },
          {
            sql: `DELETE FROM mail_attachments WHERE message_id IN (${messageScope})`,
            args: [userId],
          },
          {
            sql: `DELETE FROM mail_messages WHERE account_id IN (${accountScope})`,
            args: [userId],
          },
          {
            sql: `DELETE FROM mail_deleted_messages WHERE account_id IN (${accountScope})`,
            args: [userId],
          },
          {
            sql: `DELETE FROM mail_message_labels WHERE label_id IN (${labelScope})`,
            args: [userId],
          },
          {
            sql: "DELETE FROM mail_labels WHERE user_id = ?",
            args: [userId],
          },
          {
            sql: "DELETE FROM mail_accounts WHERE user_id = ?",
            args: [userId],
          },
          {
            sql: "DELETE FROM mail_user_state WHERE user_id = ?",
            args: [userId],
          },
        ],
        "write",
      );
    },
  };
}

function mapAccount(row: Row): AccountRow {
  return {
    id: Number(row["id"]),
    address: String(row["address"]),
    name: String(row["name"]),
    createdAt: String(row["created_at"]),
  };
}

function mapSummary(row: Row): MessageSummaryRow {
  const mailbox = row["mailbox"];
  return {
    id: Number(row["id"]),
    accountId: Number(row["account_id"]),
    fromAddress: String(row["from_address"]),
    toAddress: String(row["to_address"] ?? ""),
    subject: nullableString(row["subject"]),
    receivedAt: String(row["received_at"]),
    isRead: Number(row["is_read"] ?? 0) !== 0,
    isStarred: Number(row["is_starred"] ?? 0) !== 0,
    mailbox: mailbox === "archive" || mailbox === "sent" ? mailbox : "inbox",
    hasAttachments: Number(row["has_attachments"]) !== 0,
    labelIds: parseLabelIds(row["label_ids"]),
  };
}

function mapDraft(row: Row): DraftRow {
  return {
    id: Number(row["id"]),
    accountId: Number(row["account_id"]),
    toAddress: String(row["to_address"] ?? ""),
    subject: String(row["subject"] ?? ""),
    bodyText: String(row["body_text"] ?? ""),
    updatedAt: String(row["updated_at"]),
  };
}

function mapLabel(row: Row): LabelRow {
  const color = row["color"];
  return {
    id: Number(row["id"]),
    name: String(row["name"]),
    color: isLabelColor(color) ? color : "grey",
  };
}

function nullableString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function parseLabelIds(value: unknown): number[] {
  if (typeof value !== "string" || value.length === 0) return [];
  return value
    .split(",")
    .map((part) => Number(part))
    .filter((id) => Number.isInteger(id) && id > 0);
}

function parseJsonArray(value: unknown): string[] {
  if (typeof value !== "string") return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

function joinAddresses(value: unknown): string | null {
  const items = stringArray(value)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  return items.length > 0 ? items.join(",") : null;
}

interface ValidDetail extends ReceivedDetail {
  id: string;
  from: string;
  to: string[];
  created_at: string;
}

function validDetail(detail: ReceivedDetail): detail is ValidDetail {
  return (
    typeof detail.id === "string" &&
    detail.id.length > 0 &&
    typeof detail.from === "string" &&
    detail.from.includes("@") &&
    Array.isArray(detail.to) &&
    detail.to.length > 0 &&
    detail.to.every((item) => typeof item === "string" && item.includes("@")) &&
    typeof detail.created_at === "string" &&
    !Number.isNaN(Date.parse(detail.created_at))
  );
}

interface MappedAttachment {
  resendAttachmentId: string;
  filename: string;
  contentType: string | null;
  contentDisposition: string | null;
  contentId: string | null;
  size: number | null;
}

function mapAttachments(value: unknown): MappedAttachment[] {
  if (!Array.isArray(value)) return [];
  const result: MappedAttachment[] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    const id = item.id;
    const filename = item.filename;
    if (typeof id !== "string" || id.length === 0) continue;
    if (typeof filename !== "string" || filename.length === 0) continue;
    const size = item.size;
    result.push({
      resendAttachmentId: id,
      filename,
      contentType: nullableString(item.content_type),
      contentDisposition: nullableString(item.content_disposition),
      contentId: nullableString(item.content_id),
      size: typeof size === "number" && Number.isInteger(size) && size >= 0 ? size : null,
    });
  }
  return result;
}

function mapMessage(detail: ValidDetail): {
  cc: string | null;
  bcc: string | null;
  subject: string | null;
  bodyText: string | null;
  bodyHtml: string | null;
  messageId: string | null;
  headers: string | null;
  receivedAt: string;
  attachments: MappedAttachment[];
} {
  return {
    cc: joinAddresses(detail.cc),
    bcc: joinAddresses(detail.bcc),
    subject: nullableString(detail.subject),
    bodyText: nullableString(detail.text),
    bodyHtml: nullableString(detail.html),
    messageId: nullableString(detail.message_id),
    headers: isRecord(detail.headers) ? JSON.stringify(detail.headers) : null,
    receivedAt: new Date(detail.created_at).toISOString(),
    attachments: mapAttachments(detail.attachments),
  };
}
