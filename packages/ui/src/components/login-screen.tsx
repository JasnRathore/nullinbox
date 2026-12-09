import { useState, type FormEvent } from "react";
import { Icon } from "@iconify/react";
import { useMailClient, type CmdError } from "@nullinbox/client";

import { Button } from "./ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "./ui/card";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { mail } from "../lib/icons";

interface LoginScreenProps {
  /** Called after a successful login, so the shell can re-check auth status. */
  onAuthenticated: () => void;
}

/**
 * Username and password login. The password is sent to the runtime and never
 * persisted. The native app stores the returned session token in the OS
 * credential store; the web app receives it as an httpOnly cookie. See
 * docs/ARCHITECTURE.md, "Authentication flow".
 */
export function LoginScreen({ onAuthenticated }: LoginScreenProps) {
  const client = useMailClient();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await client.login(username.trim(), password);
      onAuthenticated();
    } catch (err) {
      setError((err as CmdError)?.message ?? "Could not log in.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="flex min-h-full items-center justify-center bg-background p-8">
      <Card className="w-full max-w-md">
        <CardHeader className="items-center text-center">
          <Icon icon={mail} className="mx-auto size-10 text-primary" />
          <CardTitle className="mt-2">Log in to nullinbox</CardTitle>
          <CardDescription>
            Enter your username and password. The password is never stored; your
            session is kept in the platform session store.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <Label htmlFor="username">Username</Label>
              <Input
                id="username"
                name="username"
                autoComplete="username"
                spellCheck={false}
                value={username}
                onChange={(event) => setUsername(event.target.value)}
              />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="password">Password</Label>
              <Input
                id="password"
                name="password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            </div>
            {error ? (
              <p className="text-sm text-destructive" role="alert">
                {error}
              </p>
            ) : null}
            <Button type="submit" disabled={submitting}>
              {submitting ? "Logging in..." : "Log in"}
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
