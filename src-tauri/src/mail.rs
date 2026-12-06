//! Inbound mail: the poll fetch/store, the foreign-mail filter, and the mail
//! list. Owns message rows and the foreign-mail filter. See
//! docs/ARCHITECTURE.md, "Polling loop", and docs/DATA_MODEL.md, "Foreign-mail
//! rule" and "Resend to SQLite mapping".

use std::collections::{BTreeSet, HashMap, HashSet};

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

use crate::error::CmdError;
use crate::resend::{self, FetchError, ReceivedEmail};
use crate::state::AppState;

/// One row of the mail list. Serializes camelCase to match `MessageSummary` in
/// docs/DATA_MODEL.md.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageSummary {
    pub id: i64,
    pub account_id: i64,
    pub from_address: String,
    pub subject: Option<String>,
    pub received_at: String,
    pub is_read: bool,
    pub has_attachments: bool,
}

/// What one poll cycle stored. `changed_accounts` holds the accounts a message
/// was stored for, so the caller can pick the single-account case.
#[derive(Debug, Default)]
pub struct PollSummary {
    pub new_messages: usize,
    pub changed_accounts: BTreeSet<i64>,
}

/// The messages for one account, newest first, with `has_attachments` derived
/// from the `attachments` table. See docs/DATA_MODEL.md, "Frontend types".
pub fn list_messages(
    state: &AppState,
    account_id: i64,
) -> Result<Vec<MessageSummary>, CmdError> {
    let conn = state
        .db
        .lock()
        .map_err(|_| CmdError::database("database lock poisoned"))?;

    let mut stmt = conn
        .prepare(
            "SELECT m.id, m.account_id, m.from_address, m.subject, m.received_at, m.is_read,
                    EXISTS(SELECT 1 FROM attachments a WHERE a.message_id = m.id)
               FROM messages m
              WHERE m.account_id = ?1
              ORDER BY m.received_at DESC, m.id DESC",
        )
        .map_err(|e| CmdError::database(format!("prepare message list: {e}")))?;
    let rows = stmt
        .query_map([account_id], |row| {
            Ok(MessageSummary {
                id: row.get(0)?,
                account_id: row.get(1)?,
                from_address: row.get(2)?,
                subject: row.get(3)?,
                received_at: row.get(4)?,
                is_read: row.get::<_, i64>(5)? != 0,
                has_attachments: row.get::<_, i64>(6)? != 0,
            })
        })
        .map_err(|e| CmdError::database(format!("read messages: {e}")))?;

    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| CmdError::database(format!("read message row: {e}")))
}

/// Fetch and store new inbound mail. Returns what changed, or a classified
/// failure. The caller (poll.rs) owns the retry/NeedsAttention policy and the
/// events. See docs/ARCHITECTURE.md, "Polling loop".
pub async fn poll_new_mail(state: &AppState) -> Result<PollSummary, FetchError> {
    let context = load_poll_context(state)?;
    let mut summary = PollSummary::default();

    let mut after: Option<String> = None;
    loop {
        let page = resend::list_received(
            &state.http,
            &context.base_url,
            &context.api_key,
            after.as_deref(),
        )
        .await?;

        // A page whose every id is an already-stored minted message ends the
        // walk early. Foreign ids are never stored, so a page carrying one is
        // not "all stored".
        let mut page_all_stored_minted = true;
        for entry in &page.data {
            let Some(id) = entry.id.as_str().filter(|id| !id.is_empty()) else {
                page_all_stored_minted = false;
                continue;
            };
            if is_stored(state, id)? {
                continue;
            }
            page_all_stored_minted = false;

            let Some(matched) = match_account(entry, &context.accounts) else {
                continue; // Foreign mail: dropped silently.
            };

            let detail = resend::get_received(&state.http, &context.base_url, &context.api_key, id)
                .await?;
            if store_detail(state, &detail, id, matched.account_id, &matched.address, &matched.recipients)? {
                summary.new_messages += 1;
                summary.changed_accounts.insert(matched.account_id);
            }
        }

        if page_all_stored_minted || !page.has_more {
            break;
        }

        // Advance the cursor to the last id. If it does not move, stop rather
        // than tight-loop.
        match page.data.iter().rev().find_map(|entry| entry.id.as_str()) {
            Some(last) if after.as_deref() != Some(last) => after = Some(last.to_string()),
            _ => break,
        }
    }

    Ok(summary)
}

/// The API key, base URL, and the lowercase minted-address map for one cycle.
struct PollContext {
    api_key: String,
    base_url: String,
    accounts: HashMap<String, i64>,
}

/// Read everything a cycle needs once, so no lock is held across an `.await`.
fn load_poll_context(state: &AppState) -> Result<PollContext, FetchError> {
    let api_key = {
        let cfg = state
            .config
            .lock()
            .map_err(|_| FetchError::other("config lock poisoned"))?;
        cfg.api_key()
            .map(str::to_string)
            .ok_or_else(|| FetchError::other("Resend API key is not configured"))?
    };

    let accounts = {
        let conn = state
            .db
            .lock()
            .map_err(|_| FetchError::other("database lock poisoned"))?;
        read_account_map(&conn).map_err(|e| FetchError::other(e.message))?
    };

    Ok(PollContext {
        api_key,
        base_url: state.resend_base_url.clone(),
        accounts,
    })
}

/// Lowercase address to account id. Minted addresses are stored lowercase.
fn read_account_map(conn: &Connection) -> Result<HashMap<String, i64>, CmdError> {
    let mut stmt = conn
        .prepare("SELECT id, address FROM accounts")
        .map_err(|e| CmdError::database(format!("prepare account map: {e}")))?;
    let rows = stmt
        .query_map([], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?)))
        .map_err(|e| CmdError::database(format!("read account map: {e}")))?;

    let mut map = HashMap::new();
    for row in rows {
        let (id, address) = row.map_err(|e| CmdError::database(format!("read account row: {e}")))?;
        map.insert(address.trim().to_lowercase(), id);
    }
    Ok(map)
}

fn is_stored(state: &AppState, resend_email_id: &str) -> Result<bool, FetchError> {
    let conn = state
        .db
        .lock()
        .map_err(|_| FetchError::other("database lock poisoned"))?;
    conn.query_row(
        "SELECT 1 FROM messages WHERE resend_email_id = ?1",
        [resend_email_id],
        |_| Ok(()),
    )
    .optional()
    .map(|found| found.is_some())
    .map_err(|e| FetchError::other(format!("check stored {resend_email_id}: {e}")))
}

/// The account a list entry belongs to. The first recipient that matches a
/// minted address wins; the match ignores case and surrounding whitespace. The
/// original recipient list is preserved for `recipients`. See
/// docs/DATA_MODEL.md, "Foreign-mail rule".
struct MatchedAccount {
    account_id: i64,
    address: String,
    recipients: Vec<String>,
}

fn match_account(entry: &ReceivedEmail, accounts: &HashMap<String, i64>) -> Option<MatchedAccount> {
    let recipients = string_array(&entry.to);
    let (account_id, address) = recipients.iter().find_map(|raw| {
        let key = raw.trim().to_lowercase();
        accounts.get(&key).map(|id| (*id, key))
    })?;
    Some(MatchedAccount {
        account_id,
        address,
        recipients,
    })
}

/// The string entries of a JSON array; non-arrays and non-string entries are
/// ignored. The list's `to` is matched against this.
fn string_array(value: &serde_json::Value) -> Vec<String> {
    value
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default()
}

/// A detail that cannot be stored. `field` names the failing required field.
struct InvalidDetail {
    field: &'static str,
    reason: String,
}

impl InvalidDetail {
    fn new(field: &'static str, reason: impl Into<String>) -> Self {
        Self {
            field,
            reason: reason.into(),
        }
    }
}

/// A validated detail ready for insert.
struct MappedMessage {
    resend_email_id: String,
    from_address: String,
    to_address: String,
    recipients: String,
    cc: Option<String>,
    bcc: Option<String>,
    subject: Option<String>,
    body_text: Option<String>,
    body_html: Option<String>,
    message_id: Option<String>,
    headers: Option<String>,
    received_at: String,
    attachments: Vec<MappedAttachment>,
}

struct MappedAttachment {
    id: String,
    filename: String,
    content_type: Option<String>,
    content_disposition: Option<String>,
    content_id: Option<String>,
    size: Option<i64>,
}

/// Validate, map, and insert one detail. An invalid message is logged and
/// skipped. A failed insert stores nothing and is retried on a later cycle.
/// Returns whether a row was stored.
fn store_detail(
    state: &AppState,
    detail: &ReceivedEmail,
    requested_id: &str,
    account_id: i64,
    to_address: &str,
    recipients: &[String],
) -> Result<bool, FetchError> {
    let mapped = match map_detail(detail, requested_id, to_address, recipients) {
        Ok(mapped) => mapped,
        Err(invalid) => {
            eprintln!(
                "nullinbox: skip message {requested_id}: field {}: {}",
                invalid.field, invalid.reason
            );
            return Ok(false);
        }
    };

    match insert_message(state, account_id, mapped) {
        Ok(()) => Ok(true),
        Err(error) => {
            eprintln!(
                "nullinbox: store message {requested_id} failed, will retry: {}",
                error.message
            );
            Ok(false)
        }
    }
}

/// Validate the required fields and map the optional ones. See
/// docs/DATA_MODEL.md, "Field validation" and "Resend to SQLite mapping".
fn map_detail(
    detail: &ReceivedEmail,
    requested_id: &str,
    to_address: &str,
    recipients: &[String],
) -> Result<MappedMessage, InvalidDetail> {
    let id = detail
        .id
        .as_str()
        .filter(|id| !id.is_empty())
        .ok_or_else(|| InvalidDetail::new("id", "missing or empty"))?
        .to_string();
    if id != requested_id {
        return Err(InvalidDetail::new(
            "id",
            format!("detail id {id} does not match requested id {requested_id}"),
        ));
    }

    let from_address = detail
        .from
        .as_str()
        .filter(|from| from.contains('@'))
        .ok_or_else(|| InvalidDetail::new("from", "missing or does not contain @"))?
        .to_string();

    validate_to(&detail.to)?;

    let received_at = detail
        .created_at
        .as_str()
        .and_then(parse_iso8601)
        .ok_or_else(|| InvalidDetail::new("created_at", "missing or not ISO 8601"))?;

    Ok(MappedMessage {
        resend_email_id: id,
        from_address,
        to_address: to_address.to_string(),
        recipients: serde_json::to_string(recipients).unwrap_or_else(|_| "[]".to_string()),
        cc: join_addresses(&detail.cc),
        bcc: join_addresses(&detail.bcc),
        subject: string_field(&detail.subject),
        body_text: string_field(&detail.text),
        body_html: string_field(&detail.html).map(|html| sanitize_html(&html)),
        message_id: string_field(&detail.message_id),
        headers: json_object(&detail.headers),
        received_at,
        attachments: map_attachments(&detail.attachments),
    })
}

/// `to` is required: a non-empty array whose every entry is a string
/// containing `@`.
fn validate_to(value: &serde_json::Value) -> Result<(), InvalidDetail> {
    let items = value
        .as_array()
        .ok_or_else(|| InvalidDetail::new("to", "not an array"))?;
    if items.is_empty() {
        return Err(InvalidDetail::new("to", "empty"));
    }
    for item in items {
        match item.as_str() {
            Some(entry) if entry.contains('@') => {}
            _ => return Err(InvalidDetail::new("to", "entry is not a string containing @")),
        }
    }
    Ok(())
}

/// Store a value only when it is a JSON string.
fn string_field(value: &serde_json::Value) -> Option<String> {
    value.as_str().map(str::to_string)
}

/// Join `cc`/`bcc` only when the value is an array whose every entry is a
/// string. Empty and whitespace-only entries are dropped; a non-array, a
/// non-string entry, or an empty result stores `NULL`.
fn join_addresses(value: &serde_json::Value) -> Option<String> {
    let items = value.as_array()?;
    let mut out = Vec::with_capacity(items.len());
    for item in items {
        let entry = item.as_str()?.trim();
        if !entry.is_empty() {
            out.push(entry);
        }
    }
    if out.is_empty() {
        None
    } else {
        Some(out.join(","))
    }
}

/// Store `headers` only when it is a JSON object.
fn json_object(value: &serde_json::Value) -> Option<String> {
    if value.is_object() {
        serde_json::to_string(value).ok()
    } else {
        None
    }
}

/// One attachment row per entry that has a non-empty `id` and `filename`. A
/// missing or malformed entry is logged and skipped. The optional fields are
/// stored only when they are a string (or, for `size`, a non-negative integer).
fn map_attachments(value: &serde_json::Value) -> Vec<MappedAttachment> {
    let Some(items) = value.as_array() else {
        return Vec::new();
    };

    let mut out = Vec::new();
    for item in items {
        let id = item.get("id").and_then(serde_json::Value::as_str);
        let filename = item.get("filename").and_then(serde_json::Value::as_str);
        let (Some(id), Some(filename)) = (id, filename) else {
            eprintln!("nullinbox: skip attachment without an id and filename");
            continue;
        };
        if id.is_empty() || filename.is_empty() {
            eprintln!("nullinbox: skip attachment with an empty id or filename");
            continue;
        }
        out.push(MappedAttachment {
            id: id.to_string(),
            filename: filename.to_string(),
            content_type: item.get("content_type").and_then(string_field),
            content_disposition: item.get("content_disposition").and_then(string_field),
            content_id: item.get("content_id").and_then(string_field),
            size: item
                .get("size")
                .and_then(serde_json::Value::as_i64)
                .filter(|size| *size >= 0),
        });
    }
    out
}

/// Normalize an ISO 8601 timestamp to `YYYY-MM-DDTHH:MM:SS.sssZ`. Accepts an
/// RFC 3339 string with an offset, or a naive string assumed to be UTC.
fn parse_iso8601(raw: &str) -> Option<String> {
    const FORMAT: &str = "%Y-%m-%dT%H:%M:%S%.3fZ";

    if let Ok(parsed) = chrono::DateTime::parse_from_rfc3339(raw) {
        return Some(parsed.with_timezone(&chrono::Utc).format(FORMAT).to_string());
    }
    if let Ok(naive) = chrono::NaiveDateTime::parse_from_str(raw, "%Y-%m-%dT%H:%M:%S%.f") {
        use chrono::TimeZone;
        return Some(chrono::Utc.from_utc_datetime(&naive).format(FORMAT).to_string());
    }
    None
}

/// Sanitize received HTML with the exact allowlist in docs/DATA_MODEL.md,
/// "Storage notes". Kept tags and attributes only; scripts, images, inline
/// styles, and every event handler are removed. Links always carry
/// `rel="noopener noreferrer"`.
fn sanitize_html(html: &str) -> String {
    const TAGS: [&str; 28] = [
        "p", "br", "hr", "ul", "ol", "li", "h1", "h2", "h3", "h4", "h5", "h6", "strong", "b",
        "em", "i", "s", "del", "blockquote", "pre", "code", "a", "table", "thead", "tbody", "tr",
        "th", "td",
    ];

    let tags: HashSet<&str> = TAGS.into_iter().collect();
    let mut tag_attributes: HashMap<&str, HashSet<&str>> = HashMap::new();
    // `rel` is not listed here: ammonia's `link_rel` adds it and rejects a
    // builder that also allowlists it.
    tag_attributes.insert("a", ["href"].into_iter().collect());
    tag_attributes.insert("th", ["colspan", "rowspan"].into_iter().collect());
    tag_attributes.insert("td", ["colspan", "rowspan"].into_iter().collect());
    let url_schemes: HashSet<&str> = ["http", "https", "mailto"].into_iter().collect();

    ammonia::Builder::default()
        .tags(tags)
        .generic_attributes(HashSet::new())
        .tag_attributes(tag_attributes)
        .url_schemes(url_schemes)
        .link_rel(Some("noopener noreferrer"))
        .clean(html)
        .to_string()
}

/// Insert the message and its attachments in one transaction. Any failure rolls
/// back the whole message.
fn insert_message(state: &AppState, account_id: i64, message: MappedMessage) -> Result<(), CmdError> {
    let mut conn = state
        .db
        .lock()
        .map_err(|_| CmdError::database("database lock poisoned"))?;
    let tx = conn
        .transaction()
        .map_err(|e| CmdError::database(format!("begin message insert: {e}")))?;

    tx.execute(
        "INSERT INTO messages
           (account_id, resend_email_id, from_address, to_address, recipients, cc, bcc,
            subject, body_text, body_html, message_id, headers, received_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
        params![
            account_id,
            message.resend_email_id,
            message.from_address,
            message.to_address,
            message.recipients,
            message.cc,
            message.bcc,
            message.subject,
            message.body_text,
            message.body_html,
            message.message_id,
            message.headers,
            message.received_at,
        ],
    )
    .map_err(|e| CmdError::database(format!("insert message {}: {e}", message.resend_email_id)))?;

    let message_id = tx.last_insert_rowid();
    for attachment in &message.attachments {
        tx.execute(
            "INSERT INTO attachments
               (resend_attachment_id, message_id, filename, content_type,
                content_disposition, content_id, size)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                attachment.id,
                message_id,
                attachment.filename,
                attachment.content_type,
                attachment.content_disposition,
                attachment.content_id,
                attachment.size,
            ],
        )
        .map_err(|e| {
            CmdError::database(format!("insert attachment {}: {e}", attachment.id))
        })?;
    }

    tx.commit()
        .map_err(|e| CmdError::database(format!("commit message insert: {e}")))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{Config, Theme};
    use crate::testing::{MockServer, Route};

    fn temp_db(name: &str) -> std::path::PathBuf {
        let path =
            std::env::temp_dir().join(format!("nullinbox-mail-{name}-{}.db", std::process::id()));
        let _ = std::fs::remove_file(&path);
        path
    }

    fn state_with(base_url: &str, name: &str) -> AppState {
        let conn = crate::db::open(&temp_db(name)).unwrap();
        let config = Config {
            stored_api_key: Some("re_test".into()),
            stored_domain: Some("example.com".into()),
            env_api_key: None,
            env_domain: None,
            theme: Theme::System,
        };
        AppState::with_resend_base_url(conn, config, base_url.to_string())
    }

    fn add_account(state: &AppState, address: &str) -> i64 {
        let conn = state.db.lock().unwrap();
        conn.execute(
            "INSERT INTO accounts (address, name) VALUES (?1, ?2)",
            params![address, "Name"],
        )
        .unwrap();
        conn.last_insert_rowid()
    }

    fn count(state: &AppState, table: &str) -> i64 {
        state
            .db
            .lock()
            .unwrap()
            .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))
            .unwrap()
    }

    /// A detail body with the given fields. `extra` is spliced in as raw JSON.
    fn detail(id: &str, from: &str, to: &str, created_at: &str, extra: &str) -> String {
        format!(
            r#"{{"id":"{id}","from":"{from}","to":{to},"subject":"Hi","created_at":"{created_at}"{extra}}}"#
        )
    }

    fn list_item(id: &str, to: &str) -> String {
        format!(
            r#"{{"id":"{id}","from":"sender@example.com","to":{to},"created_at":"2026-12-06T10:00:00.000Z","attachments":[]}}"#
        )
    }

    fn list_page(items: &[String], has_more: bool) -> String {
        format!(
            r#"{{"object":"list","has_more":{has_more},"data":[{}]}}"#,
            items.join(",")
        )
    }

    #[tokio::test]
    async fn poll_follows_pagination_and_stores_each_new_message() {
        let account = "jazz-hornet-42@example.com";
        let to = format!(r#"["{account}"]"#);
        let page1 = list_page(&[list_item("e_1", &to)], true);
        let page2 = list_page(&[list_item("e_2", &to)], false);
        let server = MockServer::routed(vec![
            Route::json("&after=", 200, page2),
            Route::json("/emails/receiving?limit=100", 200, page1),
            Route::json(
                "/emails/receiving/e_1",
                200,
                detail("e_1", "a@x.com", &to, "2026-12-06T10:00:00.000Z", ""),
            ),
            Route::json(
                "/emails/receiving/e_2",
                200,
                detail("e_2", "b@x.com", &to, "2026-12-06T11:00:00.000Z", ""),
            ),
        ]);
        let state = state_with(server.base_url(), "paginate");
        add_account(&state, account);

        let summary = poll_new_mail(&state).await.unwrap();

        assert_eq!(summary.new_messages, 2);
        assert_eq!(count(&state, "messages"), 2);
        assert_eq!(server.requests_matching("&after="), 1, "one follow-up page");
        assert_eq!(server.requests_matching("/emails/receiving/e_1"), 1);
        assert_eq!(server.requests_matching("/emails/receiving/e_2"), 1);
    }

    #[tokio::test]
    async fn poll_stops_early_on_a_page_of_already_stored_minted_ids() {
        let account = "jazz-hornet-42@example.com";
        let to = format!(r#"["{account}"]"#);
        let page1 = list_page(&[list_item("e_1", &to)], true);
        let page2 = list_page(&[list_item("e_2", &to)], false);
        let server = MockServer::routed(vec![
            Route::json("&after=", 200, page2),
            Route::json("/emails/receiving?limit=100", 200, page1),
        ]);
        let state = state_with(server.base_url(), "early-stop");
        let account_id = add_account(&state, account);
        state
            .db
            .lock()
            .unwrap()
            .execute(
                "INSERT INTO messages
                   (account_id, resend_email_id, from_address, to_address, received_at)
                 VALUES (?1, 'e_1', 'a@x.com', ?2, '2026-12-06T10:00:00.000Z')",
                params![account_id, account],
            )
            .unwrap();

        let summary = poll_new_mail(&state).await.unwrap();

        assert_eq!(summary.new_messages, 0);
        assert_eq!(server.requests_matching("&after="), 0, "must not fetch page 2");
        assert_eq!(count(&state, "messages"), 1);
    }

    #[tokio::test]
    async fn poll_is_idempotent_on_a_second_cycle() {
        let account = "jazz-hornet-42@example.com";
        let to = format!(r#"["{account}"]"#);
        let page = list_page(&[list_item("e_1", &to)], false);
        let server = MockServer::routed(vec![
            Route::json("/emails/receiving?limit=100", 200, page),
            Route::json(
                "/emails/receiving/e_1",
                200,
                detail("e_1", "a@x.com", &to, "2026-12-06T10:00:00.000Z", ""),
            ),
        ]);
        let state = state_with(server.base_url(), "idempotent");
        add_account(&state, account);

        let first = poll_new_mail(&state).await.unwrap();
        let second = poll_new_mail(&state).await.unwrap();

        assert_eq!(first.new_messages, 1);
        assert_eq!(second.new_messages, 0);
        assert_eq!(count(&state, "messages"), 1, "no duplicates");
        assert_eq!(
            server.requests_matching("/emails/receiving/e_1"),
            1,
            "the stored message is never re-fetched"
        );
    }

    #[tokio::test]
    async fn foreign_mail_is_dropped_and_first_match_wins() {
        let a = "jazz-hornet-42@example.com";
        let b = "quiet-heron-7@example.com";
        let page = list_page(
            &[
                list_item("e_foreign", r#"["someone@elsewhere.com"]"#),
                list_item("e_case", r#"["JAZZ-HORNET-42@EXAMPLE.COM"]"#),
                list_item("e_first", &format!(r#"["{b}","{a}"]"#)),
            ],
            false,
        );
        let server = MockServer::routed(vec![
            Route::json("/emails/receiving?limit=100", 200, page),
            Route::json(
                "/emails/receiving/e_case",
                200,
                detail(
                    "e_case",
                    "sender@x.com",
                    &format!(r#"["JAZZ-HORNET-42@EXAMPLE.COM"]"#),
                    "2026-12-06T10:00:00.000Z",
                    "",
                ),
            ),
            Route::json(
                "/emails/receiving/e_first",
                200,
                detail(
                    "e_first",
                    "sender@x.com",
                    &format!(r#"["{b}","{a}"]"#),
                    "2026-12-06T11:00:00.000Z",
                    "",
                ),
            ),
        ]);
        let state = state_with(server.base_url(), "foreign");
        let a_id = add_account(&state, a);
        let b_id = add_account(&state, b);

        poll_new_mail(&state).await.unwrap();

        assert_eq!(count(&state, "messages"), 2, "foreign mail is not stored");
        assert_eq!(
            server.requests_matching("/emails/receiving/e_foreign"),
            0,
            "foreign mail is never fetched"
        );

        let (case_account, case_to): (i64, String) = state
            .db
            .lock()
            .unwrap()
            .query_row(
                "SELECT account_id, to_address FROM messages WHERE resend_email_id = 'e_case'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(case_account, a_id, "case-insensitive match");
        assert_eq!(case_to, a, "the matched address is stored lowercase");

        let first_account: i64 = state
            .db
            .lock()
            .unwrap()
            .query_row(
                "SELECT account_id FROM messages WHERE resend_email_id = 'e_first'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(first_account, b_id, "the first matching recipient wins");
    }

    #[tokio::test]
    async fn a_failed_attachment_insert_rolls_back_the_message() {
        let account = "jazz-hornet-42@example.com";
        let to = format!(r#"["{account}"]"#);
        let page = list_page(&[list_item("e_atomic", &to)], false);
        let extra = r#","attachments":[{"id":"att_1","filename":"ok.pdf"},{"id":"att_2","filename":"fail.pdf"}]"#;
        let server = MockServer::routed(vec![
            Route::json("/emails/receiving?limit=100", 200, page),
            Route::json(
                "/emails/receiving/e_atomic",
                200,
                detail("e_atomic", "a@x.com", &to, "2026-12-06T10:00:00.000Z", extra),
            ),
        ]);
        let state = state_with(server.base_url(), "atomic");
        add_account(&state, account);
        state
            .db
            .lock()
            .unwrap()
            .execute_batch(
                "CREATE TRIGGER fail_attachment BEFORE INSERT ON attachments
                   WHEN NEW.filename = 'fail.pdf'
                   BEGIN SELECT RAISE(ABORT, 'boom'); END;",
            )
            .unwrap();

        let summary = poll_new_mail(&state).await.unwrap();

        assert_eq!(summary.new_messages, 0);
        assert_eq!(count(&state, "messages"), 0, "the message insert rolls back");
        assert_eq!(count(&state, "attachments"), 0);
    }

    #[tokio::test]
    async fn required_field_failures_skip_the_message() {
        let account = "jazz-hornet-42@example.com";
        let to = format!(r#"["{account}"]"#);
        let page = list_page(
            &[
                list_item("e_nofrom", &to),
                list_item("e_noto", &to),
                list_item("e_badtime", &to),
                list_item("e_mismatch", &to),
            ],
            false,
        );
        let server = MockServer::routed(vec![
            Route::json("/emails/receiving?limit=100", 200, page),
            Route::json(
                "/emails/receiving/e_nofrom",
                200,
                r#"{"id":"e_nofrom","from":"not-an-address","to":["jazz-hornet-42@example.com"],"created_at":"2026-12-06T10:00:00.000Z"}"#,
            ),
            Route::json(
                "/emails/receiving/e_noto",
                200,
                r#"{"id":"e_noto","from":"a@x.com","to":[],"created_at":"2026-12-06T10:00:00.000Z"}"#,
            ),
            Route::json(
                "/emails/receiving/e_badtime",
                200,
                r#"{"id":"e_badtime","from":"a@x.com","to":["jazz-hornet-42@example.com"],"created_at":"yesterday"}"#,
            ),
            Route::json(
                "/emails/receiving/e_mismatch",
                200,
                r#"{"id":"e_other","from":"a@x.com","to":["jazz-hornet-42@example.com"],"created_at":"2026-12-06T10:00:00.000Z"}"#,
            ),
        ]);
        let state = state_with(server.base_url(), "invalid");
        add_account(&state, account);

        let summary = poll_new_mail(&state).await.unwrap();

        assert_eq!(summary.new_messages, 0);
        assert_eq!(count(&state, "messages"), 0);
    }

    #[tokio::test]
    async fn stored_html_is_sanitized_and_timestamps_normalized() {
        let account = "jazz-hornet-42@example.com";
        let to = format!(r#"["{account}"]"#);
        let page = list_page(&[list_item("e_html", &to)], false);
        let extra = r#","html":"<p style=\"color:red\" onclick=\"x()\"><script>alert(1)</script>Hi <a href=\"https://e.com\" rel=\"opener\">link</a><img src=\"http://x/y.png\"></p>","text":"plain","message_id":"<m@x>","headers":{"x":"y"},"cc":[" c@x.com ","  "],"bcc":["b@x.com"]"#;
        let server = MockServer::routed(vec![
            Route::json("/emails/receiving?limit=100", 200, page),
            Route::json(
                "/emails/receiving/e_html",
                200,
                detail("e_html", "a@x.com", &to, "2026-12-06T10:00:00.500Z", extra),
            ),
        ]);
        let state = state_with(server.base_url(), "html");
        add_account(&state, account);

        poll_new_mail(&state).await.unwrap();

        let (body_html, cc, bcc, received_at): (String, Option<String>, Option<String>, String) =
            state
                .db
                .lock()
                .unwrap()
                .query_row(
                    "SELECT body_html, cc, bcc, received_at FROM messages WHERE resend_email_id = 'e_html'",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                )
                .unwrap();

        assert!(!body_html.contains("script"), "script stripped: {body_html}");
        assert!(!body_html.contains("onclick"), "event handler stripped");
        assert!(!body_html.contains("style="), "inline style stripped");
        assert!(!body_html.contains("<img"), "remote image removed");
        assert!(
            body_html.contains("rel=\"noopener noreferrer\""),
            "links carry rel: {body_html}"
        );
        assert!(body_html.contains("href=\"https://e.com\""), "href kept");
        assert_eq!(cc.as_deref(), Some("c@x.com"), "cc joined and trimmed");
        assert_eq!(bcc.as_deref(), Some("b@x.com"));
        assert_eq!(received_at, "2026-12-06T10:00:00.500Z");
    }

    #[test]
    fn sanitizer_allowlist_matches_the_doc() {
        let cleaned = sanitize_html(
            "<div><p>ok</p><script>bad()</script><img src=\"http://x/y.png\"></div>\
             <span style=\"color:red\" onmouseover=\"x()\">styled</span>\
             <a href=\"https://e.com\" rel=\"opener\">link</a>\
             <a href=\"javascript:alert(1)\">bad</a>",
        );

        assert!(cleaned.contains("<p>ok</p>"));
        assert!(!cleaned.contains("<div>"), "unlisted tag dropped");
        assert!(!cleaned.contains("script"));
        assert!(!cleaned.contains("<img"));
        assert!(!cleaned.contains("style="));
        assert!(!cleaned.contains("onmouseover"));
        assert!(cleaned.contains("rel=\"noopener noreferrer\""));
        assert!(!cleaned.contains("javascript:"), "bad scheme rejected");
    }

    #[test]
    fn list_messages_is_newest_first_and_marks_attachments() {
        let state = state_with("http://127.0.0.1:1", "list");
        let account_id = add_account(&state, "jazz-hornet-42@example.com");
        {
            let conn = state.db.lock().unwrap();
            conn.execute(
                "INSERT INTO messages
                   (account_id, resend_email_id, from_address, to_address, received_at, subject)
                 VALUES (?1, 'e_old', 'old@x.com', 'jazz-hornet-42@example.com', '2026-12-06T09:00:00.000Z', NULL)",
                [account_id],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO messages
                   (account_id, resend_email_id, from_address, to_address, received_at, subject)
                 VALUES (?1, 'e_new', 'new@x.com', 'jazz-hornet-42@example.com', '2026-12-06T12:00:00.000Z', 'Hello')",
                [account_id],
            )
            .unwrap();
            let new_id = conn.last_insert_rowid();
            conn.execute(
                "INSERT INTO attachments (resend_attachment_id, message_id, filename)
                 VALUES ('att_1', ?1, 'note.pdf')",
                [new_id],
            )
            .unwrap();
        }

        let messages = list_messages(&state, account_id).unwrap();

        assert_eq!(messages.len(), 2);
        assert_eq!(messages[0].from_address, "new@x.com", "newest first");
        assert_eq!(messages[0].subject.as_deref(), Some("Hello"));
        assert!(messages[0].has_attachments);
        assert_eq!(messages[1].from_address, "old@x.com");
        assert!(!messages[1].has_attachments);
        assert!(messages[1].subject.is_none());
        assert!(!messages[0].is_read);
    }
}

