import {
  openDB,
  type DBSchema,
  type IDBPDatabase,
} from "idb";

import type {
  Account,
  AttachmentMeta,
  MessageFull,
  MessageSummary,
} from "@nullinbox/client";

import { displayName } from "./mint";

/**
 * The browser-local store. It mirrors the native SQLite schema in
 * docs/DATA_MODEL.md with camelCase fields and IndexedDB object stores.
 */

export interface ConfigRow {
  key: string;
  value: string;
}

export interface StoredAccount {
  id: number;
  address: string;
  name: string;
  createdAt: string;
}

export interface StoredMessage {
  id: number;
  accountId: number;
  resendEmailId: string;
  fromAddress: string;
  toAddress: string;
  recipients: string[];
  cc: string | null;
  bcc: string | null;
  subject: string | null;
  bodyText: string | null;
  bodyHtml: string | null;
  messageId: string | null;
  headers: Record<string, unknown> | null;
  receivedAt: string;
  isRead: boolean;
  hasAttachments: boolean;
}

export interface StoredAttachment {
  id: number;
  messageId: number;
  resendAttachmentId: string;
  filename: string;
  contentType: string | null;
  contentDisposition: string | null;
  contentId: string | null;
  size: number | null;
}

export interface Tombstone {
  resendEmailId: string;
  deletedAt: string;
}

interface NullinboxDB extends DBSchema {
  config: { key: string; value: ConfigRow };
  accounts: {
    key: number;
    value: StoredAccount;
    indexes: { "by-address": string };
  };
  messages: {
    key: number;
    value: StoredMessage;
    indexes: {
      "by-account": number;
      "by-received": string;
      "by-resend": string;
    };
  };
  attachments: {
    key: number;
    value: StoredAttachment;
    indexes: { "by-message": number };
  };
  deletedMessages: { key: string; value: Tombstone };
  /** A local-first response cache keyed by request shape. */
  cache: { key: string; value: CacheEntry };
}

/** A cached API response, so the client can render before the network answers. */
export interface CacheEntry {
  key: string;
  value: unknown;
  updatedAt: string;
}

/** The shape of a Resend received message. Fields are parsed at the boundary. */
export interface ReceivedDetail {
  id?: unknown;
  from?: unknown;
  to?: unknown;
  cc?: unknown;
  bcc?: unknown;
  subject?: unknown;
  text?: unknown;
  html?: unknown;
  message_id?: unknown;
  headers?: unknown;
  created_at?: unknown;
  attachments?: unknown;
}

export interface MailStoreOptions {
  dbName?: string;
  sanitize?: (html: string) => string;
  now?: () => string;
}

export interface MailStore {
  getConfig(key: string): Promise<string | null>;
  setConfig(key: string, value: string): Promise<void>;
  listAccounts(): Promise<Account[]>;
  getAccount(id: number): Promise<Account | null>;
  insertAccount(address: string, name?: string): Promise<Account>;
  deleteAccount(id: number): Promise<boolean>;
  listMessages(accountId: number): Promise<MessageSummary[]>;
  getMessage(id: number): Promise<MessageFull | null>;
  markRead(id: number, read: boolean): Promise<boolean>;
  deleteMessage(id: number): Promise<boolean>;
  isKnown(resendEmailId: string): Promise<boolean>;
  insertMessage(accountId: number, detail: ReceivedDetail): Promise<boolean>;
  /** Local-first response cache. Optional so test doubles need not implement it. */
  getCache?<T>(key: string): Promise<T | null>;
  setCache?(key: string, value: unknown): Promise<void>;
  deleteCache?(key: string): Promise<void>;
  /** Delete every cache entry whose key starts with `prefix`. */
  clearCachePrefix?(prefix: string): Promise<void>;
}

const DEFAULT_DB = "nullinbox-web";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isConstraintError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    (error as { name?: unknown }).name === "ConstraintError"
  );
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

/** Join a recipient array, dropping empty entries. Null when nothing remains. */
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
      contentType: stringOrNull(item.content_type),
      contentDisposition: stringOrNull(item.content_disposition),
      contentId: stringOrNull(item.content_id),
      size: typeof size === "number" && Number.isInteger(size) && size >= 0 ? size : null,
    });
  }
  return result;
}

export function createMailStore(options: MailStoreOptions = {}): MailStore {
  const dbName = options.dbName ?? DEFAULT_DB;
  const sanitize = options.sanitize ?? ((html: string) => html);
  const now = options.now ?? (() => new Date().toISOString());

  let dbPromise: Promise<IDBPDatabase<NullinboxDB>> | null = null;

  function db(): Promise<IDBPDatabase<NullinboxDB>> {
    if (dbPromise === null) {
      dbPromise = openDB<NullinboxDB>(dbName, 2, {
        upgrade(database, oldVersion) {
          if (oldVersion < 1) {
            database.createObjectStore("config", { keyPath: "key" });

            const accounts = database.createObjectStore("accounts", {
              keyPath: "id",
              autoIncrement: true,
            });
            accounts.createIndex("by-address", "address", { unique: true });

            const messages = database.createObjectStore("messages", {
              keyPath: "id",
              autoIncrement: true,
            });
            messages.createIndex("by-account", "accountId");
            messages.createIndex("by-received", "receivedAt");
            messages.createIndex("by-resend", "resendEmailId", { unique: true });

            const attachments = database.createObjectStore("attachments", {
              keyPath: "id",
              autoIncrement: true,
            });
            attachments.createIndex("by-message", "messageId");

            database.createObjectStore("deletedMessages", { keyPath: "resendEmailId" });
          }
          if (oldVersion < 2) {
            database.createObjectStore("cache", { keyPath: "key" });
          }
        },
      });
    }
    return dbPromise;
  }

  function toAccount(row: StoredAccount): Account {
    return {
      id: row.id,
      address: row.address,
      name: row.name,
      createdAt: row.createdAt,
    };
  }

  function toSummary(row: StoredMessage): MessageSummary {
    return {
      id: row.id,
      accountId: row.accountId,
      fromAddress: row.fromAddress,
      subject: row.subject,
      receivedAt: row.receivedAt,
      isRead: row.isRead,
      hasAttachments: row.hasAttachments,
    };
  }

  function toAttachmentMeta(row: StoredAttachment): AttachmentMeta {
    return {
      id: row.resendAttachmentId,
      filename: row.filename,
      contentType: row.contentType,
      contentDisposition: row.contentDisposition,
      contentId: row.contentId,
      size: row.size,
    };
  }

  function mapMessage(
    accountId: number,
    detail: ReceivedDetail,
  ): { message: Omit<StoredMessage, "id">; attachments: MappedAttachment[] } | null {
    if (!validDetail(detail)) return null;
    const attachments = mapAttachments(detail.attachments);
    const html = typeof detail.html === "string" ? detail.html : null;

    return {
      message: {
        accountId,
        resendEmailId: detail.id,
        fromAddress: detail.from,
        toAddress: detail.to
          .map((item) => String(item).trim().toLowerCase())
          .find((item) => item.length > 0) ?? "",
        recipients: detail.to.map((item) => String(item)),
        cc: joinAddresses(detail.cc),
        bcc: joinAddresses(detail.bcc),
        subject: stringOrNull(detail.subject),
        bodyText: stringOrNull(detail.text),
        bodyHtml: html === null ? null : sanitize(html),
        messageId: stringOrNull(detail.message_id),
        headers: isRecord(detail.headers) ? detail.headers : null,
        receivedAt: new Date(detail.created_at).toISOString(),
        isRead: false,
        hasAttachments: attachments.length > 0,
      },
      attachments,
    };
  }

  return {
    async getConfig(key) {
      const row = await (await db()).get("config", key);
      return row?.value ?? null;
    },

    async setConfig(key, value) {
      await (await db()).put("config", { key, value });
    },

    async listAccounts() {
      const rows = await (await db()).getAll("accounts");
      return rows.sort((a, b) => a.id - b.id).map(toAccount);
    },

    async getAccount(id) {
      const row = await (await db()).get("accounts", id);
      return row === undefined ? null : toAccount(row);
    },

    async insertAccount(address, name) {
      const account: Omit<StoredAccount, "id"> = {
        address,
        name: name ?? displayName(address.split("@")[0] ?? ""),
        createdAt: now(),
      };
      const database = await db();
      const id = await database.add("accounts", account as StoredAccount);
      const row = await database.get("accounts", id);
      if (row === undefined) throw new Error("The inserted account could not be read");
      return toAccount(row);
    },

    async deleteAccount(id) {
      const database = await db();
      const tx = database.transaction(["accounts", "messages", "attachments"], "readwrite");
      const account = await tx.objectStore("accounts").get(id);
      if (account === undefined) {
        await tx.done;
        return false;
      }

      const messages = await tx.objectStore("messages").index("by-account").getAll(id);
      for (const message of messages) {
        const keys = await tx
          .objectStore("attachments")
          .index("by-message")
          .getAllKeys(message.id);
        for (const key of keys) {
          await tx.objectStore("attachments").delete(key);
        }
        await tx.objectStore("messages").delete(message.id);
      }
      await tx.objectStore("accounts").delete(id);
      await tx.done;
      return true;
    },

    async listMessages(accountId) {
      const rows = await (await db())
        .getAllFromIndex("messages", "by-account", accountId);
      return rows
        .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt) || b.id - a.id)
        .map(toSummary);
    },

    async getMessage(id) {
      const database = await db();
      const message = await database.get("messages", id);
      if (message === undefined) return null;
      const attachments = await database.getAllFromIndex(
        "attachments",
        "by-message",
        id,
      );
      return {
        ...toSummary(message),
        toAddress: message.toAddress,
        recipients: message.recipients,
        cc: message.cc,
        bcc: message.bcc,
        bodyText: message.bodyText,
        bodyHtml: message.bodyHtml,
        attachments: attachments.map(toAttachmentMeta),
      };
    },

    async markRead(id, read) {
      const database = await db();
      const message = await database.get("messages", id);
      if (message === undefined) return false;
      await database.put("messages", { ...message, isRead: read });
      return true;
    },

    async deleteMessage(id) {
      const database = await db();
      const tx = database.transaction(
        ["messages", "attachments", "deletedMessages"],
        "readwrite",
      );
      const message = await tx.objectStore("messages").get(id);
      if (message === undefined) {
        await tx.done;
        return false;
      }

      const keys = await tx
        .objectStore("attachments")
        .index("by-message")
        .getAllKeys(id);
      for (const key of keys) {
        await tx.objectStore("attachments").delete(key);
      }
      await tx.objectStore("messages").delete(id);
      await tx.objectStore("deletedMessages").put({
        resendEmailId: message.resendEmailId,
        deletedAt: now(),
      });
      await tx.done;
      return true;
    },

    async isKnown(resendEmailId) {
      const database = await db();
      const [stored, tombstone] = await Promise.all([
        database.getFromIndex("messages", "by-resend", resendEmailId),
        database.get("deletedMessages", resendEmailId),
      ]);
      return stored !== undefined || tombstone !== undefined;
    },

    async insertMessage(accountId, detail) {
      const mapped = mapMessage(accountId, detail);
      if (mapped === null) return false;

      const database = await db();
      const tx = database.transaction(["messages", "attachments"], "readwrite");
      try {
        const messageId = await tx.objectStore("messages").add(
          mapped.message as StoredMessage,
        );
        for (const attachment of mapped.attachments) {
          await tx.objectStore("attachments").add({
            ...attachment,
            messageId,
          } as StoredAttachment);
        }
        await tx.done;
        return true;
      } catch (error) {
        // A unique resendEmailId aborts the transaction. Consume the abort so
        // it does not surface as an unhandled rejection.
        try {
          await tx.done;
        } catch {
          // The transaction already aborted.
        }
        if (isConstraintError(error)) return false;
        throw error;
      }
    },

    async getCache<T>(key: string) {
      const row = await (await db()).get("cache", key);
      return row === undefined ? null : (row.value as T);
    },

    async setCache(key, value) {
      await (await db()).put("cache", { key, value, updatedAt: now() });
    },

    async deleteCache(key) {
      await (await db()).delete("cache", key);
    },

    async clearCachePrefix(prefix) {
      const database = await db();
      const keys = await database.getAllKeys("cache");
      const tx = database.transaction("cache", "readwrite");
      for (const key of keys) {
        if (key.startsWith(prefix)) await tx.store.delete(key);
      }
      await tx.done;
    },
  };
}