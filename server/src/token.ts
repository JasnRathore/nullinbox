import { sign, verify } from "hono/jwt";
import { ApiError } from "./errors.js";
import type { Env, SessionClaims } from "./types.js";

const ALGORITHM = "HS256";

/**
 * Sign an expiring session token for a user.
 *
 * The payload carries the user id and the issued/expiry times only. It never
 * carries the password or the password hash.
 */
export async function signSession(
  env: Env,
  userId: number,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<{ token: string; expiresAt: string }> {
  const exp = nowSeconds + env.sessionTtlSeconds;
  const claims: SessionClaims = { sub: String(userId), iat: nowSeconds, exp };
  const token = await sign(
    claims as unknown as Record<string, unknown>,
    env.sessionSecret,
    ALGORITHM,
  );
  return { token, expiresAt: new Date(exp * 1000).toISOString() };
}

/**
 * Verify a session token's signature and expiry, returning its claims.
 *
 * Any failure (bad signature, expired, malformed) becomes the same generic
 * 401 so the client cannot distinguish the cause.
 */
export async function verifySession(
  env: Env,
  token: string,
): Promise<SessionClaims> {
  let payload: Record<string, unknown>;
  try {
    payload = (await verify(
      token,
      env.sessionSecret,
      ALGORITHM,
    )) as Record<string, unknown>;
  } catch {
    throw unauthorized();
  }

  const sub = payload.sub;
  const exp = payload.exp;
  if (typeof sub !== "string" || sub.length === 0 || typeof exp !== "number") {
    throw unauthorized();
  }
  return { sub, iat: typeof payload.iat === "number" ? payload.iat : 0, exp };
}

function unauthorized(): ApiError {
  return new ApiError(401, "unauthorized", "Authentication required");
}
