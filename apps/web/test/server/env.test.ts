import { describe, expect, it } from "vitest";
import { parseEnv } from "../../src/lib/server/env";
import { ConfigError } from "../../src/lib/server/errors";

const VALID = {
  RESEND_KEY: "re_abc123",
  DOMAIN: "example.com",
  TURSO_URL: "libsql://db.turso.io",
  TURSO_TOKEN: "tok",
  SESSION_SECRET: "a".repeat(48),
};

describe("parseEnv", () => {
  it("returns a typed Env and normalizes the domain", () => {
    const env = parseEnv({ ...VALID, DOMAIN: "  EXample.COM. " });
    expect(env).toEqual({
      resendKey: "re_abc123",
      domain: "example.com",
      sessionSecret: "a".repeat(48),
      sessionTtlSeconds: 12 * 60 * 60,
      tursoUrl: "libsql://db.turso.io",
      tursoToken: "tok",
    });
  });

  it("honors SESSION_TTL_SECONDS when set", () => {
    const env = parseEnv({ ...VALID, SESSION_TTL_SECONDS: "900" });
    expect(env.sessionTtlSeconds).toBe(900);
  });

  it("lists each missing variable without leaking values", () => {
    const error = captureError(() =>
      parseEnv({
        RESEND_KEY: "re_super_secret_value_should_not_leak",
        DOMAIN: "not a domain",
      }),
    );
    expect(error).toBeInstanceOf(ConfigError);
    const configError = error as ConfigError;
    expect([...configError.variables]).toEqual(
      expect.arrayContaining(["DOMAIN", "SESSION_SECRET", "TURSO_URL", "TURSO_TOKEN"]),
    );
    expect(configError.message).not.toContain("re_super_secret_value_should_not_leak");
  });

  it("rejects a malformed Resend key", () => {
    const error = captureError(() => parseEnv({ ...VALID, RESEND_KEY: "sending_key" }));
    expect((error as ConfigError).variables).toContain("RESEND_KEY");
  });

  it("rejects a short session secret", () => {
    const error = captureError(() => parseEnv({ ...VALID, SESSION_SECRET: "too-short" }));
    expect((error as ConfigError).variables).toContain("SESSION_SECRET");
  });

  it("rejects a non-URL Turso URL", () => {
    const error = captureError(() => parseEnv({ ...VALID, TURSO_URL: "db.turso.io" }));
    expect((error as ConfigError).variables).toContain("TURSO_URL");
  });

  it("rejects a session secret that equals the Turso token", () => {
    const shared = "a".repeat(48);
    const error = captureError(() =>
      parseEnv({ ...VALID, SESSION_SECRET: shared, TURSO_TOKEN: shared }),
    );
    expect((error as ConfigError).variables).toContain("SESSION_SECRET");
  });

  it("rejects a session secret that equals the Resend key", () => {
    const shared = `re_${"x".repeat(40)}`;
    const error = captureError(() =>
      parseEnv({ ...VALID, RESEND_KEY: shared, SESSION_SECRET: shared }),
    );
    expect((error as ConfigError).variables).toContain("SESSION_SECRET");
  });

  it("rejects a non-integer session TTL", () => {
    const error = captureError(() => parseEnv({ ...VALID, SESSION_TTL_SECONDS: "soon" }));
    expect((error as ConfigError).variables).toContain("SESSION_TTL_SECONDS");
  });

  it("rejects an oversized session TTL", () => {
    const error = captureError(() =>
      parseEnv({ ...VALID, SESSION_TTL_SECONDS: String(31 * 24 * 60 * 60) }),
    );
    expect((error as ConfigError).variables).toContain("SESSION_TTL_SECONDS");
  });
});

function captureError(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("expected the call to throw");
}
