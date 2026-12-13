import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Icon } from "@iconify/react";
import { useMailClient, type AdminUser, type CmdError } from "@nullinbox/client";

import { ConfirmDialog } from "./confirm-dialog";
import { close, key, plus, shield, trash } from "../lib/icons";
import { cn } from "../lib/utils";

interface AdminPanelProps {
  open: boolean;
  onClose: () => void;
  /**
   * The service rejected an admin call with `forbidden`: the signed-in user is
   * no longer an admin. The shell drops admin mode and shows a notice.
   */
  onForbidden: () => void;
  /** The session expired (`unauthorized`); the shell returns to login. */
  onSessionExpired: () => void;
}

/** A short local rendering of the stored ISO 8601 timestamp. */
function formatCreatedAt(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

/** The pill that marks an admin account. */
function AdminTag() {
  return (
    <span className="inline-flex items-center gap-1 rounded-[4px] bg-nm-field px-1.5 py-[1px] text-[10.5px] leading-[15px] font-semibold text-nm-ink-2">
      <Icon icon={shield} className="size-2.5" />
      Admin
    </span>
  );
}

/** A Notion switch, used for the create-user admin grant. */
function Switch({
  checked,
  disabled,
  label,
  onChange,
}: {
  checked: boolean;
  disabled?: boolean;
  label: string;
  onChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative h-5 w-[34px] shrink-0 rounded-full transition-colors disabled:opacity-50",
        checked ? "bg-nm-btn" : "bg-nm-line-2",
      )}
    >
      <span
        aria-hidden
        className={cn(
          "absolute top-0.5 size-4 rounded-full shadow-sm transition-all",
          checked ? "left-[16px] bg-nm-btn-ink" : "left-0.5 bg-nm-panel",
        )}
      />
    </button>
  );
}

/** One hairline-separated field row: a fixed label and a control. */
function FieldRow({
  label,
  htmlFor,
  children,
}: {
  label: string;
  htmlFor?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-center gap-3 px-3 py-2.5">
      {htmlFor ? (
        <label htmlFor={htmlFor} className="w-24 shrink-0 text-[13px] text-nm-ink-2">
          {label}
        </label>
      ) : (
        <span className="w-24 shrink-0 text-[13px] text-nm-ink-2">{label}</span>
      )}
      <div className="flex min-w-0 flex-1 items-center justify-end">{children}</div>
    </div>
  );
}

/** A small ghost icon button for a row action. */
function IconAction({
  label,
  icon,
  onClick,
  disabled,
}: {
  label: string;
  icon: Parameters<typeof Icon>[0]["icon"];
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
      className="flex size-7 items-center justify-center rounded-md text-nm-ink-2 transition-colors hover:bg-nm-hover hover:text-nm-ink disabled:pointer-events-none disabled:opacity-40"
    >
      <Icon icon={icon} className="size-[15px]" />
    </button>
  );
}

/**
 * The admin surface: create users, grant or revoke admin, reset a password, and
 * delete a user. Present as a modal per the design frame, full screen on a
 * phone. Only reachable when the signed-in user is an admin; a `forbidden` from
 * any action means the server no longer treats the signed-in user as an admin,
 * so the shell hides admin mode. See docs/SERVER.md.
 */
export function AdminPanel({
  open,
  onClose,
  onForbidden,
  onSessionExpired,
}: AdminPanelProps) {
  const client = useMailClient();
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [createUsername, setCreateUsername] = useState("");
  const [createPassword, setCreatePassword] = useState("");
  const [createIsAdmin, setCreateIsAdmin] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const [rowBusy, setRowBusy] = useState<number | null>(null);

  const [resetFor, setResetFor] = useState<AdminUser | null>(null);
  const [resetPassword, setResetPassword] = useState("");
  const [resetting, setResetting] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);

  const [pendingDelete, setPendingDelete] = useState<AdminUser | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const busy =
    creating || resetting || deleting || rowBusy !== null || pendingDelete !== null;

  const handleError = useCallback(
    (err: unknown, fallback: string, setError: (value: string) => void) => {
      const cmd = err as CmdError | undefined;
      if (cmd?.code === "forbidden") {
        onForbidden();
        return;
      }
      if (cmd?.code === "unauthorized") {
        onSessionExpired();
        return;
      }
      const message = cmd?.message;
      setError(typeof message === "string" && message.length > 0 ? message : fallback);
    },
    [onForbidden, onSessionExpired],
  );

  const reloadUsers = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const list = await client.adminListUsers();
      setUsers(list);
    } catch (err) {
      handleError(err, "Could not load users.", setLoadError);
    } finally {
      setLoading(false);
    }
  }, [client, handleError]);

  useEffect(() => {
    if (!open) return;
    setCreateUsername("");
    setCreatePassword("");
    setCreateIsAdmin(false);
    setCreateError(null);
    setActionError(null);
    setResetFor(null);
    setResetPassword("");
    setResetError(null);
    setPendingDelete(null);
    setDeleteError(null);
    void reloadUsers();
  }, [open, reloadUsers]);

  useEffect(() => {
    if (!open) return;
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [open, busy, onClose]);

  if (!open) return null;

  async function handleCreate(event: FormEvent) {
    event.preventDefault();
    setCreateError(null);
    setCreating(true);
    try {
      const created = await client.adminCreateUser(
        createUsername.trim(),
        createPassword,
        createIsAdmin,
      );
      setUsers((current) => [...current, created]);
      setCreateUsername("");
      setCreatePassword("");
      setCreateIsAdmin(false);
    } catch (err) {
      handleError(err, "Could not create the user.", setCreateError);
    } finally {
      setCreating(false);
    }
  }

  async function toggleAdmin(user: AdminUser) {
    setActionError(null);
    setRowBusy(user.id);
    try {
      const updated = await client.adminSetAdmin(user.id, !user.isAdmin);
      setUsers((current) => current.map((row) => (row.id === updated.id ? updated : row)));
    } catch (err) {
      handleError(err, "Could not change admin access.", setActionError);
    } finally {
      setRowBusy(null);
    }
  }

  function startReset(user: AdminUser) {
    setActionError(null);
    setResetError(null);
    setResetPassword("");
    setResetFor(user);
  }

  async function confirmReset() {
    if (!resetFor) return;
    setResetting(true);
    setResetError(null);
    try {
      await client.adminResetPassword(resetFor.id, resetPassword);
      setResetFor(null);
      setResetPassword("");
    } catch (err) {
      handleError(err, "Could not reset the password.", setResetError);
    } finally {
      setResetting(false);
    }
  }

  async function confirmDelete() {
    if (!pendingDelete) return;
    const { id } = pendingDelete;
    setDeleting(true);
    setDeleteError(null);
    try {
      await client.adminDeleteUser(id);
      setUsers((current) => current.filter((row) => row.id !== id));
      setPendingDelete(null);
    } catch (err) {
      handleError(err, "Could not delete the user.", setDeleteError);
    } finally {
      setDeleting(false);
    }
  }

  const sectionLabel =
    "text-[11px] font-semibold tracking-[0.04em] text-nm-ink-3 uppercase";
  const inputRow =
    "min-w-0 flex-1 bg-transparent text-right text-[13.5px] text-nm-ink outline-none placeholder:text-nm-ink-3";

  return (
    <div
      className="fixed inset-0 z-50 flex items-stretch justify-center bg-[var(--nm-scrim)] p-0 md:items-center md:p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="admin-panel-title"
        className="flex h-full w-full flex-col bg-nm-panel md:h-auto md:max-h-[85vh] md:w-[560px] md:rounded-[14px] md:shadow-[var(--nm-shadow)]"
      >
        <header className="flex h-14 shrink-0 items-center justify-between border-b border-nm-line px-4">
          <h2 id="admin-panel-title" className="text-[15px] font-semibold text-nm-ink-strong">
            Admin
          </h2>
          <button
            type="button"
            aria-label="Close admin panel"
            title="Close"
            onClick={onClose}
            disabled={busy}
            className="flex size-8 items-center justify-center rounded-md text-nm-ink-2 transition-colors hover:bg-nm-hover hover:text-nm-ink disabled:opacity-40"
          >
            <Icon icon={close} className="size-[17px]" />
          </button>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
          <form onSubmit={handleCreate}>
            <h3 className={sectionLabel}>Create a user</h3>
            <div className="mt-2 overflow-hidden rounded-lg border border-nm-line">
              <div className="flex items-center gap-3 border-b border-nm-line px-3 py-2.5">
                <label htmlFor="admin-new-username" className="w-24 shrink-0 text-[13px] text-nm-ink-2">
                  Username
                </label>
                <input
                  id="admin-new-username"
                  name="admin-new-username"
                  autoComplete="off"
                  spellCheck={false}
                  value={createUsername}
                  onChange={(event) => setCreateUsername(event.target.value)}
                  disabled={creating}
                  required
                  className={inputRow}
                />
              </div>
              <div className="flex items-center gap-3 border-b border-nm-line px-3 py-2.5">
                <label htmlFor="admin-new-password" className="w-24 shrink-0 text-[13px] text-nm-ink-2">
                  Password
                </label>
                <input
                  id="admin-new-password"
                  name="admin-new-password"
                  type="password"
                  autoComplete="new-password"
                  value={createPassword}
                  onChange={(event) => setCreatePassword(event.target.value)}
                  disabled={creating}
                  required
                  className={inputRow}
                />
              </div>
              <FieldRow label="Grant admin">
                <Switch
                  label="Grant admin"
                  checked={createIsAdmin}
                  disabled={creating}
                  onChange={setCreateIsAdmin}
                />
              </FieldRow>
            </div>
            {createError ? (
              <p role="alert" className="mt-2 text-[12.5px] text-destructive">
                {createError}
              </p>
            ) : null}
            <button
              type="submit"
              disabled={creating}
              className="mt-3 flex h-9 w-full items-center justify-center gap-1.5 rounded-md bg-nm-btn text-[13.5px] font-medium text-nm-btn-ink transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              <Icon icon={plus} className="size-4" />
              {creating ? "Creating..." : "Create user"}
            </button>
          </form>

          {resetFor ? (
            <div className="mt-4 rounded-lg border border-nm-line p-3">
              <h3 className="flex items-center gap-2 text-[13px] font-medium text-nm-ink-strong">
                <Icon icon={key} className="size-4 text-nm-ink-2" />
                Reset password for {resetFor.username}
              </h3>
              <input
                aria-label="New password"
                type="password"
                autoComplete="new-password"
                value={resetPassword}
                onChange={(event) => setResetPassword(event.target.value)}
                disabled={resetting}
                autoFocus
                className="mt-2 h-8 w-full rounded-md border border-nm-line-2 bg-nm-field px-2.5 text-[13.5px] text-nm-ink outline-none focus-visible:border-nm-accent"
              />
              {resetError ? (
                <p role="alert" className="mt-2 text-[12.5px] text-destructive">
                  {resetError}
                </p>
              ) : null}
              <div className="mt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setResetFor(null)}
                  disabled={resetting}
                  className="h-8 rounded-md border border-nm-line-2 px-3 text-[13px] text-nm-ink-2 transition-colors hover:bg-nm-hover disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => void confirmReset()}
                  disabled={resetting || resetPassword.length === 0}
                  className="h-8 rounded-md bg-nm-btn px-3 text-[13px] font-medium text-nm-btn-ink transition-opacity hover:opacity-90 disabled:opacity-50"
                >
                  {resetting ? "Saving..." : "Reset password"}
                </button>
              </div>
            </div>
          ) : null}

          {actionError ? (
            <p role="alert" className="mt-4 text-[12.5px] text-destructive">
              {actionError}
            </p>
          ) : null}

          <div className="mt-6 flex items-center justify-between">
            <h3 className={sectionLabel}>Users</h3>
            <button
              type="button"
              onClick={() => void reloadUsers()}
              disabled={loading}
              className="rounded-md px-1.5 py-0.5 text-[12.5px] text-nm-ink-2 transition-colors hover:bg-nm-hover hover:text-nm-ink disabled:opacity-50"
            >
              {loading ? "Loading..." : "Refresh"}
            </button>
          </div>

          <ul className="mt-2 overflow-hidden rounded-lg border border-nm-line">
            {loadError ? (
              <li role="alert" className="px-3 py-3 text-[13px] text-destructive">
                {loadError}
              </li>
            ) : loading && users.length === 0 ? (
              <li className="px-3 py-3 text-[13px] text-nm-ink-2">Loading users...</li>
            ) : users.length === 0 ? (
              <li className="px-3 py-3 text-[13px] text-nm-ink-2">No users yet.</li>
            ) : (
              users.map((user, index) => (
                <li
                  key={user.id}
                  className={cn(
                    "flex items-center gap-3 px-3 py-2.5",
                    index > 0 && "border-t border-nm-line",
                  )}
                >
                  <span
                    aria-hidden
                    className="flex size-8 shrink-0 items-center justify-center rounded-full bg-nm-field text-[13px] font-medium text-nm-ink-2"
                  >
                    {user.username.charAt(0).toUpperCase()}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-[14px] font-medium text-nm-ink-strong">
                        {user.username}
                      </span>
                      {user.isAdmin ? <AdminTag /> : null}
                    </div>
                    <p className="truncate text-[12px] text-nm-ink-2">
                      Created {formatCreatedAt(user.createdAt)}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() => void toggleAdmin(user)}
                      disabled={busy && rowBusy !== user.id}
                      className="rounded-md px-1.5 py-0.5 text-[12.5px] text-nm-ink-2 transition-colors hover:bg-nm-hover hover:text-nm-ink disabled:opacity-50"
                    >
                      {rowBusy === user.id
                        ? "Saving..."
                        : user.isAdmin
                          ? "Revoke admin"
                          : "Grant admin"}
                    </button>
                    <IconAction
                      label={`Reset password for ${user.username}`}
                      icon={key}
                      onClick={() => startReset(user)}
                      disabled={busy}
                    />
                    <IconAction
                      label={`Delete ${user.username}`}
                      icon={trash}
                      onClick={() => {
                        setDeleteError(null);
                        setPendingDelete(user);
                      }}
                      disabled={busy}
                    />
                  </div>
                </li>
              ))
            )}
          </ul>
        </div>
      </div>

      <ConfirmDialog
        open={pendingDelete !== null}
        title="Delete user?"
        description={
          pendingDelete ? (
            <>
              This permanently deletes{" "}
              <span className="font-medium text-foreground">{pendingDelete.username}</span>. They
              lose access on their next request. This cannot be undone.
            </>
          ) : null
        }
        confirmLabel="Delete user"
        busy={deleting}
        error={deleteError}
        onConfirm={() => void confirmDelete()}
        onCancel={() => {
          if (deleting) return;
          setPendingDelete(null);
          setDeleteError(null);
        }}
      />
    </div>
  );
}
