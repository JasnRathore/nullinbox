import { ConfigError } from "./errors.js";
import type { Env } from "./types.js";

export type EnvSource = Record<string, string | undefined>;

const DOMAIN_RE =
  /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

const DEFAULT_SESSION_TTL_SECONDS = 12 * 60 * 60;
const MAX_SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
const MIN_SESSION_SECRET_LENGTH = 32;

function normalizeDomain(raw: string): string | null {
  const value = raw.trim().replace(/\.$/, "").toLowerCase();
  if (value.length === 0 || value.length > 253 || !DOMAIN_RE.test(value)) {
    return null;
  }
  return value;
}

/**
 * Parse raw environment variables into the typed `Env`.
 *
 * This is the one place environment values are read. It throws `ConfigError`
 * listing the offending variable names and the reason; it never includes a
 * value in the message.
 */
export function parseEnv(source: EnvSource): Env {
  const problems: { variable: string; reason: string }[] = [];

  const resendKey = (source.RESEND_KEY ?? "").trim();
  if (resendKey.length === 0) {
    problems.push({ variable: "RESEND_KEY", reason: "is required" });
  } else if (!resendKey.startsWith("re_") || /\s/.test(resendKey)) {
    problems.push({
      variable: "RESEND_KEY",
      reason: "must start with re_ and contain no whitespace",
    });
  }

  const rawDomain = (source.DOMAIN ?? "").trim();
  const domain = normalizeDomain(rawDomain);
  if (domain === null) {
    problems.push({ variable: "DOMAIN", reason: "must be a valid DNS name" });
  }

  const sessionSecret = source.SESSION_SECRET ?? "";
  if (sessionSecret.length < MIN_SESSION_SECRET_LENGTH) {
    problems.push({
      variable: "SESSION_SECRET",
      reason: `is required and must be at least ${MIN_SESSION_SECRET_LENGTH} characters`,
    });
  }

  const tursoUrl = (source.TURSO_URL ?? "").trim();
  if (tursoUrl.length === 0) {
    problems.push({ variable: "TURSO_URL", reason: "is required" });
  } else if (!/^(libsql|https?|wss?):\/\//.test(tursoUrl)) {
    problems.push({
      variable: "TURSO_URL",
      reason: "must be a libsql://, http(s)://, or ws(s):// URL",
    });
  }

  const tursoToken = (source.TURSO_TOKEN ?? "").trim();
  if (tursoToken.length === 0) {
    problems.push({ variable: "TURSO_TOKEN", reason: "is required" });
  }

  if (
    sessionSecret.length >= MIN_SESSION_SECRET_LENGTH &&
    (sessionSecret.trim() === tursoToken || sessionSecret.trim() === resendKey)
  ) {
    problems.push({
      variable: "SESSION_SECRET",
      reason: "must be a value distinct from TURSO_TOKEN and RESEND_KEY",
    });
  }

  const sessionTtlSeconds = parseTtl(source.SESSION_TTL_SECONDS, problems);
  if (problems.length > 0 || domain === null) {
    const summary = problems.map((p) => `${p.variable} ${p.reason}`).join("; ");
    throw new ConfigError(
      problems.map((p) => p.variable),
      `Invalid server configuration: ${summary}`,
    );
  }

  return {
    resendKey,
    domain,
    sessionSecret,
    sessionTtlSeconds,
    tursoUrl,
    tursoToken,
  };
}

function parseTtl(
  raw: string | undefined,
  problems: { variable: string; reason: string }[],
): number {
  if (raw === undefined || raw.trim() === "") {
    return DEFAULT_SESSION_TTL_SECONDS;
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    problems.push({
      variable: "SESSION_TTL_SECONDS",
      reason: "must be a positive integer when set",
    });
    return DEFAULT_SESSION_TTL_SECONDS;
  }
  if (value > MAX_SESSION_TTL_SECONDS) {
    problems.push({
      variable: "SESSION_TTL_SECONDS",
      reason: `must be at most ${MAX_SESSION_TTL_SECONDS} seconds`,
    });
    return DEFAULT_SESSION_TTL_SECONDS;
  }
  return value;
}
