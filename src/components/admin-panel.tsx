import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Icon } from "@iconify/react";

import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { close, key, plus, shield, trash, users as usersIcon } from "@/lib/icons";
import {
  adminCreateUser,
  adminDeleteUser,
  adminListUsers,
  adminResetPassword,
  adminSetAdmin,
  type AdminUser,
  type CmdError,
} from "@/lib/tauri";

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
  return date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/**
 * The admin surface: list users, create one with a password, grant or revoke
 * admin, reset a password, and delete a user. Only reachable when the signed-in
 * user is an admin; a `forbidden` from any action means the server no longer
 * treats the signed-in user as an admin, so the shell hides admin mode. See
 * docs/SERVER.md.
 */
export function AdminPanel({
  open,
  onClose,
  onForbidden,
  onSessionExpired,
}: AdminPanelProps) {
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

  // A `forbidden` means the signed-in user lost admin; hand it to the shell.
  // An `unauthorized` means the session expired; return to login. Any other
  // failure is shown next to the action that caused it.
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
      const list = await adminListUsers();
      setUsers(list);
    } catch (err) {
      handleError(err, "Could not load users.", setLoadError);
    } finally {
      setLoading(false);
    }
  }, [handleError]);

  // Load the list each time the panel opens, and reset any in-progress form.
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
      const created = await adminCreateUser(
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
      const updated = await adminSetAdmin(user.id, !user.isAdmin);
      setUsers((current) =>
        current.map((row) => (row.id === updated.id ? updated : row)),
      );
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
      await adminResetPassword(resetFor.id, resetPassword);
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
      await adminDeleteUser(id);
      setUsers((current) => current.filter((row) => row.id !== id));
      setPendingDelete(null);
    } catch (err) {
      handleError(err, "Could not delete the user.", setDeleteError);
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="admin-panel-title"
        className="flex max-h-full w-full max-w-2xl flex-col rounded-xl border bg-background p-6 shadow-lg"
      >
        <div className="flex items-center justify-between">
          <h2
            id="admin-panel-title"
            className="flex items-center gap-2 text-lg font-semibold"
          >
            <Icon icon={shield} className="size-5 text-primary" />
            Admin
          </h2>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-8"
            aria-label="Close admin panel"
            title="Close"
            onClick={onClose}
            disabled={busy}
          >
            <Icon icon={close} className="size-4" />
          </Button>
        </div>

        <p className="mt-1 text-sm text-muted-foreground">
          Create users and manage who can administer the service.
        </p>

        <form
          onSubmit={handleCreate}
          className="mt-4 flex flex-col gap-3 rounded-lg border p-4"
        >
          <h3 className="text-sm font-medium">Create a user</h3>
          <div className="flex flex-col gap-3 sm:flex-row">
            <div className="flex flex-1 flex-col gap-2">
              <Label htmlFor="admin-new-username">Username</Label>
              <Input
                id="admin-new-username"
                name="admin-new-username"
                autoComplete="off"
                spellCheck={false}
                value={createUsername}
                onChange={(event) => setCreateUsername(event.target.value)}
                disabled={creating}
                required
              />
            </div>
            <div className="flex flex-1 flex-col gap-2">
              <Label htmlFor="admin-new-password">Password</Label>
              <Input
                id="admin-new-password"
                name="admin-new-password"
                type="password"
                autoComplete="new-password"
                value={createPassword}
                onChange={(event) => setCreatePassword(event.target.value)}
                disabled={creating}
                required
              />
            </div>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={createIsAdmin}
              onChange={(event) => setCreateIsAdmin(event.target.checked)}
              disabled={creating}
            />
            Grant admin
          </label>
          {createError ? (
            <p role="alert" className="text-sm text-destructive">
              {createError}
            </p>
          ) : null}
          <div className="flex justify-end">
            <Button type="submit" size="sm" disabled={creating}>
              <Icon icon={plus} />
              {creating ? "Creating..." : "Create user"}
            </Button>
          </div>
        </form>

        {resetFor ? (
          <div className="mt-4 flex flex-col gap-3 rounded-lg border p-4">
            <h3 className="flex items-center gap-2 text-sm font-medium">
              <Icon icon={key} className="size-4" />
              Reset password for {resetFor.username}
            </h3>
            <div className="flex flex-col gap-2">
              <Label htmlFor="admin-reset-password">New password</Label>
              <Input
                id="admin-reset-password"
                name="admin-reset-password"
                type="password"
                autoComplete="new-password"
                value={resetPassword}
                onChange={(event) => setResetPassword(event.target.value)}
                disabled={resetting}
                autoFocus
              />
            </div>
            {resetError ? (
              <p role="alert" className="text-sm text-destructive">
                {resetError}
              </p>
            ) : null}
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setResetFor(null)}
                disabled={resetting}
              >
                Cancel
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={() => void confirmReset()}
                disabled={resetting || resetPassword.length === 0}
              >
                {resetting ? "Saving..." : "Reset password"}
              </Button>
            </div>
          </div>
        ) : null}

        {actionError ? (
          <p role="alert" className="mt-4 text-sm text-destructive">
            {actionError}
          </p>
        ) : null}

        <div className="mt-4 flex min-h-0 flex-1 flex-col">
          <div className="flex items-center justify-between">
            <h3 className="flex items-center gap-2 text-sm font-medium">
              <Icon icon={usersIcon} className="size-4" />
              Users
            </h3>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => void reloadUsers()}
              disabled={loading}
            >
              {loading ? "Loading..." : "Refresh"}
            </Button>
          </div>

          <div className="mt-2 min-h-0 flex-1 overflow-y-auto rounded-lg border">
            {loadError ? (
              <p role="alert" className="p-4 text-sm text-destructive">
                {loadError}
              </p>
            ) : loading && users.length === 0 ? (
              <p className="p-4 text-sm text-muted-foreground">Loading users...</p>
            ) : users.length === 0 ? (
              <p className="p-4 text-sm text-muted-foreground">No users yet.</p>
            ) : (
              <ul className="divide-y">
                {users.map((user) => (
                  <li
                    key={user.id}
                    className="flex flex-wrap items-center gap-3 px-4 py-3"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-sm font-medium">
                          {user.username}
                        </span>
                        {user.isAdmin ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-xs text-primary">
                            <Icon icon={shield} className="size-3" />
                            Admin
                          </span>
                        ) : null}
                      </div>
                      <p className="text-xs text-muted-foreground">
                        Created {formatCreatedAt(user.createdAt)}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => void toggleAdmin(user)}
                        disabled={busy && rowBusy !== user.id}
                      >
                        {rowBusy === user.id
                          ? "Saving..."
                          : user.isAdmin
                            ? "Revoke admin"
                            : "Grant admin"}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-8"
                        aria-label={`Reset password for ${user.username}`}
                        title="Reset password"
                        onClick={() => startReset(user)}
                        disabled={busy}
                      >
                        <Icon icon={key} className="size-4" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-8"
                        aria-label={`Delete ${user.username}`}
                        title="Delete user"
                        onClick={() => {
                          setDeleteError(null);
                          setPendingDelete(user);
                        }}
                        disabled={busy}
                      >
                        <Icon icon={trash} className="size-4" />
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={pendingDelete !== null}
        title="Delete user?"
        description={
          pendingDelete ? (
            <>
              This permanently deletes{" "}
              <span className="font-medium text-foreground">
                {pendingDelete.username}
              </span>
              . They lose access on their next request. This cannot be undone.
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
