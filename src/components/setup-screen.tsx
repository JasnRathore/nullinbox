import { useState, type FormEvent } from "react";
import { Icon } from "@iconify/react";

import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { mail } from "@/lib/icons";
import { saveConfig, type CmdError } from "@/lib/tauri";

interface SetupScreenProps {
  /** Called after the config is saved, so the shell can re-check setup status. */
  onConfigured: () => void;
}

/**
 * First-run setup: the Resend API key and the domain. The key is handed to Rust
 * and never read back; see docs/DESIGN.md decision 16 and docs/SETUP.md.
 */
export function SetupScreen({ onConfigured }: SetupScreenProps) {
  const [apiKey, setApiKey] = useState("");
  const [domain, setDomain] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setSaving(true);
    try {
      await saveConfig(apiKey, domain);
      onConfigured();
    } catch (err) {
      setError((err as CmdError)?.message ?? "Could not save configuration.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex min-h-full items-center justify-center bg-background p-8">
      <Card className="w-full max-w-md">
        <CardHeader className="items-center text-center">
          <Icon icon={mail} className="mx-auto size-10 text-primary" />
          <CardTitle className="mt-2">Set up nullinbox</CardTitle>
          <CardDescription>
            Enter your Resend API key and the domain you own. The key stays in
            the Rust process and never reaches the frontend.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <Label htmlFor="api-key">Resend API key</Label>
              <Input
                id="api-key"
                name="api-key"
                autoComplete="off"
                spellCheck={false}
                placeholder="re_..."
                value={apiKey}
                onChange={(event) => setApiKey(event.target.value)}
              />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="domain">Domain</Label>
              <Input
                id="domain"
                name="domain"
                autoComplete="off"
                spellCheck={false}
                placeholder="example.com"
                value={domain}
                onChange={(event) => setDomain(event.target.value)}
              />
            </div>
            {error ? (
              <p className="text-sm text-destructive" role="alert">
                {error}
              </p>
            ) : null}
            <Button type="submit" disabled={saving}>
              {saving ? "Saving..." : "Save and continue"}
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
