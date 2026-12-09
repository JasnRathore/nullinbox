import { createHmac, timingSafeEqual } from "node:crypto";

import { ApiError } from "./errors";
import type { Env, SessionClaims } from "./types";

const ALGORITHM = "HS256";
const CURRENT_SECONDS = () => Math.floor(Date.now() / 1000);

function base64url(value: string): string {
  return Buffer.from(value, "utf8").toString("base64url");
}

/** HMAC-SHA256 over the signing input, base64url encoded. */
function signature(signingInput: string, secret: string): string {
  return createHmac("sha256", secret).update(signingInput).digest("base64url");
}

/**
 * Sign an expiring session token for a user.
 *
 * The payload carries the user id and the issued and expiry times only. It
 * never carries the password or the password hash. The token is a standard
 * HS256 JWS, so it stays compatible with tokens issued before the API moved to
 * Next.js route handlers.
 */
export async function signSession(
  env: Env,
  userId: number,
  nowSeconds = CURRENT_SECONDS(),
): Promise<{ token: string; expiresAt: string }> {
  const exp = nowSeconds + env.sessionTtlSeconds;
  const header = base64url(JSON.stringify({ alg: ALGORITHM, typ: "JWT" }));
  const payload = base64url(JSON.stringify({ sub: String(userId), iat: nowSeconds, exp }));
  const token = `${header}.${payload}.${signature(`${header}.${payload}`, env.sessionSecret)}`;
  return { token, expiresAt: new Date(exp * 1000).toISOString() };
}

/**
 * Verify a session token's signature and expiry, returning its claims.
 *
 * Any failure (bad signature, expired, malformed) becomes the same generic 401
 * so the client cannot distinguish the cause.
 */
export async function verifySession(env: Env, token: string): Promise<SessionClaims> {
  const parts = token.split(".");
  if (parts.length !== 3) {
    throw unauthorized();
  }
  const [header, payload, provided] = parts;
  const expected = signature(`${header}.${payload}`, env.sessionSecret);
  const providedBytes = Buffer.from(provided);
  const expectedBytes = Buffer.from(expected);
  if (
    providedBytes.length !== expectedBytes.length ||
    !timingSafeEqual(providedBytes, expectedBytes)
  ) {
    throw unauthorized();
  }

  let claims: Record<string, unknown>;
  try {
    claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Record<
      string,
      unknown
    >;
  } catch {
    throw unauthorized();
  }

  const sub = claims.sub;
  const exp = claims.exp;
  if (typeof sub !== "string" || sub.length === 0 || typeof exp !== "number") {
    throw unauthorized();
  }
  if (exp <= CURRENT_SECONDS()) {
    throw unauthorized();
  }
  return { sub, iat: typeof claims.iat === "number" ? claims.iat : 0, exp };
}

function unauthorized(): ApiError {
  return new ApiError(401, "unauthorized", "Authentication required");
}