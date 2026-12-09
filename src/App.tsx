import { MailClientProvider, ThemeProvider } from "@nullinbox/client";
import { AppShell } from "@nullinbox/ui";

import { nativeClient } from "@/lib/native-client";

/**
 * The desktop entry. The shared `AppShell` renders the screens; the native
 * client provides the Tauri-backed data and the event subscriptions.
 */
function App() {
  return (
    <MailClientProvider client={nativeClient}>
      <ThemeProvider>
        <AppShell />
      </ThemeProvider>
    </MailClientProvider>
  );
}

export default App;