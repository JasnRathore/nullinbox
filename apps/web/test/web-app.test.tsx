// @vitest-environment jsdom
import { MailClientProvider, ThemeProvider, type MailClient } from "@nullinbox/client";
import { AppShell } from "@nullinbox/ui";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

beforeAll(() => {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: (query: string) => ({
      matches: true,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }),
  });
});

afterEach(cleanup);

const createdAt = "2026-12-09T00:00:00.000Z";

/** A stateful fake: login flips the auth status the shell reads back. */
function fakeClient(options: { isAdmin?: boolean } = {}): MailClient {
  const admin = options.isAdmin ?? false;
  let authenticated = false;
  const auth = (): { authenticated: boolean; domain: string | null; isAdmin: boolean } => ({
    authenticated,
    domain: authenticated ? "nullinbox.fun" : null,
    isAdmin: admin,
  });

  return {
    getAuthStatus: async () => auth(),
    refreshAuthStatus: async () => auth(),
    login: async () => {
      authenticated = true;
      return auth();
    },
    logout: async () => {
      authenticated = false;
    },
    getSettings: async () => ({ theme: "system" }),
    setTheme: async () => {},
    listAccounts: async () => [],
    addAccount: async () => ({
      id: 1,
      address: "jazz-hornet-42@nullinbox.fun",
      name: "Jazz Hornet 42",
      createdAt,
    }),
    deleteAccount: async () => {},
    listMessages: async () => [],
    getMessage: async () => {
      throw { code: "message_not_found", message: "No such message" };
    },
    markRead: async () => {},
    deleteMessage: async () => {},
    pollNow: async () => {},
    sendEmail: async () => ({ id: "sent_1" }),
    adminListUsers: async () => [{ id: 1, username: "alice", isAdmin: true, createdAt }],
    adminCreateUser: async (username, _password, isAdmin) => ({
      id: 2,
      username,
      isAdmin,
      createdAt,
    }),
    adminSetAdmin: async (id, isAdmin) => ({
      id,
      username: "alice",
      isAdmin,
      createdAt,
    }),
    adminResetPassword: async () => {},
    adminDeleteUser: async () => {},
    onMailRefresh: () => () => {},
    onPollAuthError: () => () => {},
  };
}

describe("web app shell", () => {
  it("logs in, mints an account, and shows the empty mail list", async () => {
    const user = userEvent.setup();
    render(
      <MailClientProvider client={fakeClient()}>
        <ThemeProvider>
          <AppShell />
        </ThemeProvider>
      </MailClientProvider>,
    );

    expect(await screen.findByRole("heading", { name: "Log in" })).toBeTruthy();

    await user.type(screen.getByLabelText("Username"), "alice");
    await user.type(screen.getByLabelText("Password"), "hunter2");
    await user.click(screen.getByRole("button", { name: "Log in" }));

    expect(await screen.findByText("No accounts yet")).toBeTruthy();

    // The sidebar add button and the empty-state add button both match.
    const addButtons = screen.getAllByRole("button", { name: /Add account/i });
    await user.click(addButtons[addButtons.length - 1]);

    // The name appears in the sidebar; the address in the empty list state.
    expect((await screen.findAllByText("Jazz Hornet 42")).length).toBeGreaterThan(0);
    expect(
      (await screen.findAllByText("jazz-hornet-42@nullinbox.fun", { exact: false })).length,
    ).toBeGreaterThan(0);
    expect(await screen.findByText("Your mail list is empty")).toBeTruthy();
  });

  it("opens the admin panel for an admin and lists users", async () => {
    const user = userEvent.setup();
    render(
      <MailClientProvider client={fakeClient({ isAdmin: true })}>
        <ThemeProvider>
          <AppShell />
        </ThemeProvider>
      </MailClientProvider>,
    );

    expect(await screen.findByRole("heading", { name: "Log in" })).toBeTruthy();
    await user.type(screen.getByLabelText("Username"), "alice");
    await user.type(screen.getByLabelText("Password"), "hunter2");
    await user.click(screen.getByRole("button", { name: "Log in" }));

    await user.click(await screen.findByRole("button", { name: "Admin" }));

    expect(await screen.findByRole("heading", { name: "Admin" })).toBeTruthy();
    expect(await screen.findByText("alice")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Create user" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Revoke admin" })).toBeTruthy();
  });
});