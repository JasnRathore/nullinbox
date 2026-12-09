"use client";

import { Button } from "@nullinbox/ui";

/**
 * Temporary web entry. The shared app shell replaces this page when the web
 * `MailClient` lands. See docs/WEB_PLATFORM.md.
 */
export default function Page() {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-4 bg-background p-8 text-foreground">
      <h1 className="text-2xl font-semibold tracking-tight">nullinbox</h1>
      <p className="max-w-sm text-center text-sm text-muted-foreground">
        The web app is under construction. The shared components and the API are
        wired at this origin.
      </p>
      <Button type="button">Shared UI is live</Button>
    </main>
  );
}