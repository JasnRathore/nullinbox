"use client";

import { MailClientProvider, ThemeProvider } from "@nullinbox/client";
import { AppShell } from "@nullinbox/ui";

import { createWebClient } from "@/lib/web-client";

/**
 * One web client per browser session. It is safe at module scope: it opens no
 * IndexedDB connection and touches no browser API until a method is called.
 */
const client = createWebClient();

/**
 * The web entry. The shared `AppShell` renders the screens; the web client
 * provides the same-origin API calls and the IndexedDB store.
 */
export function WebApp() {
  return (
    <MailClientProvider client={client}>
      <ThemeProvider>
        <AppShell />
      </ThemeProvider>
    </MailClientProvider>
  );
}