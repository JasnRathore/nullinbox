import type { Env } from "./types.js";

/** Environment variables whose values must never appear in output. */
export const SECRET_ENV_KEYS = ["RESEND_KEY", "TURSO_TOKEN", "SESSION_SECRET"] as const;

/** Collect non-empty secret values from raw environment variables. */
export function envSecrets(
  source: Record<string, string | undefined>,
): string[] {
  return SECRET_ENV_KEYS.map((name) => source[name]).filter(
    (value): value is string => typeof value === "string" && value.length > 0,
  );
}

/** Collect non-empty secret values from a validated `Env`. */
export function collectSecrets(env: Env): string[] {
  return [env.resendKey, env.tursoToken, env.sessionSecret].filter(
    (value) => value.length > 0,
  );
}

/** True when `text` contains any of the given secret values. */
export function containsSecret(text: string, secrets: readonly string[]): boolean {
  return secrets.some((secret) => secret.length > 0 && text.includes(secret));
}

/** Replace every secret value in `text` with a placeholder. */
export function redactSecrets(text: string, secrets: readonly string[]): string {
  let output = text;
  for (const secret of secrets) {
    if (secret.length > 0) {
      output = output.split(secret).join("[redacted]");
    }
  }
  return output;
}
