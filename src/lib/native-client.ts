import { listen } from "@tauri-apps/api/event";
import type {
  MailClient,
  MailRefreshPayload,
  PollAuthErrorPayload,
} from "@nullinbox/client";

import * as tauri from "./tauri";

/**
 * Subscribe to a Tauri event and return an unsubscribe function. The listener
 * is registered asynchronously, so the cleanup waits for the registration when
 * it is torn down before `listen` resolves.
 */
function subscribe<T>(
  event: string,
  handler: (payload: T) => void,
): () => void {
  let dispose: (() => void) | undefined;
  let active = true;
  void listen<T>(event, (message) => handler(message.payload)).then((unlisten) => {
    if (active) dispose = unlisten;
    else unlisten();
  });
  return () => {
    active = false;
    dispose?.();
  };
}

/** The native `MailClient`: the Tauri command surface plus its event bus. */
export const nativeClient: MailClient = {
  getAuthStatus: tauri.getAuthStatus,
  login: tauri.login,
  logout: tauri.logout,
  refreshAuthStatus: tauri.refreshAuthStatus,
  getSettings: tauri.getSettings,
  setTheme: tauri.setTheme,
  listAccounts: tauri.listAccounts,
  addAccount: tauri.addAccount,
  deleteAccount: tauri.deleteAccount,
  listMessages: tauri.listMessages,
  getMessage: tauri.getMessage,
  markRead: tauri.markRead,
  setStarred: tauri.setStarred,
  setArchived: tauri.setArchived,
  deleteMessage: tauri.deleteMessage,
  listDrafts: tauri.listDrafts,
  saveDraft: tauri.saveDraft,
  deleteDraft: tauri.deleteDraft,
  listLabels: tauri.listLabels,
  createLabel: tauri.createLabel,
  deleteLabel: tauri.deleteLabel,
  setMessageLabel: tauri.setMessageLabel,
  pollNow: tauri.pollNow,
  sendEmail: tauri.sendEmail,
  adminListUsers: tauri.adminListUsers,
  adminCreateUser: tauri.adminCreateUser,
  adminSetAdmin: tauri.adminSetAdmin,
  adminResetPassword: tauri.adminResetPassword,
  adminDeleteUser: tauri.adminDeleteUser,
  onMailRefresh(handler) {
    return subscribe<MailRefreshPayload>("mail-refresh", handler);
  },
  onPollAuthError(handler) {
    return subscribe<PollAuthErrorPayload>("poll-auth-error", handler);
  },
};