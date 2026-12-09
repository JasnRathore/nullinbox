import { describe, expect, it } from "vitest";
import { ApiError } from "../../src/lib/server/errors";
import { signSession, verifySession } from "../../src/lib/server/token";
import { TEST_ENV } from "./helpers";

describe("session tokens", () => {
  it("signs a token that verifies back to the user id", async () => {
    const { token, expiresAt } = await signSession(TEST_ENV, 42);
    expect(token.split(".")).toHaveLength(3);
    expect(new Date(expiresAt).getTime()).toBeGreaterThan(Date.now());
    const claims = await verifySession(TEST_ENV, token);
    expect(claims.sub).toBe("42");
    expect(claims.exp).toBeGreaterThan(claims.iat);
  });

  it("rejects an expired token", async () => {
    const past = Math.floor(Date.now() / 1000) - 7200;
    const { token } = await signSession(TEST_ENV, 1, past);
    await expect(verifySession(TEST_ENV, token)).rejects.toBeInstanceOf(ApiError);
  });

  it("rejects a token signed with a different secret", async () => {
    const { token } = await signSession(
      { ...TEST_ENV, sessionSecret: "another-secret-value-at-least-32-chars-long" },
      1,
    );
    await expect(verifySession(TEST_ENV, token)).rejects.toBeInstanceOf(ApiError);
  });

  it("rejects a tampered token", async () => {
    const { token } = await signSession(TEST_ENV, 1);
    const tampered = `${token.slice(0, -2)}xy`;
    await expect(verifySession(TEST_ENV, tampered)).rejects.toBeInstanceOf(ApiError);
  });
});
