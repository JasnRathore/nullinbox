import { ApiError, ConfigError, UpstreamError } from "./errors";
import { collectSecrets, containsSecret, redactSecrets } from "./secrets";
import { readSessionCookie } from "./session-cookie";
import { verifySession } from "./token";
import type { Deps, Json, UserRow } from "./types";

const MAX_BODY_BYTES = 2 * 1024 * 1024;

export interface AuthUser {
  userId: number;
  username: string;
  isAdmin: boolean;
}

/** A JSON response with the documented error envelope on failure. */
export function json(body: unknown, status = 200): Response {
  return Response.json(body, { status });
}

/** Read the request body with a hard byte cap, then parse it as JSON. */
export async function readJson(request: Request): Promise<unknown> {
  const text = await readBodyText(request, MAX_BODY_BYTES);
  if (text.length === 0) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/**
 * Read the request body with a hard byte cap. Reading the stream, rather than
 * trusting `Content-Length`, closes the bypass where a chunked or length-less
 * request exceeds the limit.
 */
async function readBodyText(request: Request, limit: number): Promise<string> {
  const declared = Number(request.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > limit) {
    throw new ApiError(413, "payload_too_large", "The request body is too large");
  }

  const body = request.body;
  if (body === null) return "";

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value === undefined) continue;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      throw new ApiError(413, "payload_too_large", "The request body is too large");
    }
    chunks.push(value);
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

/** Map any thrown value to the documented JSON error response. */
export function errorResponse(error: unknown, deps: Deps | undefined): Response {
  const secrets = deps === undefined ? [] : collectSecrets(deps.env);

  if (error instanceof ApiError) {
    return json({ error: { code: error.code, message: error.message } }, error.status);
  }
  if (error instanceof ConfigError) {
    return json({ error: { code: "config_error", message: error.message } }, 500);
  }
  if (error instanceof UpstreamError) {
    return upstreamError(error, secrets);
  }
  // Do not log the error object: it may carry upstream details.
  console.error("Unhandled server error");
  return json({ error: { code: "internal_error", message: "Internal server error" } }, 500);
}

function upstreamError(error: UpstreamError, secrets: readonly string[]): Response {
  const { status, body } = error;
  if (status === 0) {
    return json(
      { error: { code: "upstream_unavailable", message: "The mail provider is unavailable" } },
      503,
    );
  }
  if (status === 429) {
    return json(
      { error: { code: "rate_limited", message: "The mail provider rate limit was reached" } },
      429,
    );
  }
  if (status === 404) {
    return json({ error: { code: "not_found", message: "Not found" } }, 404);
  }
  if (status === 401 || status === 403 || status >= 500) {
    return json(
      { error: { code: "upstream_error", message: "The mail provider rejected the request" } },
      502,
    );
  }
  const upstream = upstreamMessage(body);
  const message =
    upstream !== null && !containsSecret(upstream, secrets)
      ? redactSecrets(upstream, secrets)
      : null;
  return json(
    {
      error: {
        code: "invalid_request",
        message: message ?? "The mail provider rejected the request",
      },
    },
    400,
  );
}

/** A short, non-secret message from a Resend error body, if present. */
function upstreamMessage(body: unknown): string | null {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return null;
  const message = (body as Record<string, unknown>).message;
  if (typeof message === "string" && message.length > 0 && message.length <= 300) {
    return message;
  }
  return null;
}

/** Reject a proxied payload that somehow carries a server-side secret. */
export function assertNoSecretLeak(payload: Json, secrets: readonly string[]): void {
  if (containsSecret(JSON.stringify(payload) ?? "", secrets)) {
    throw new ApiError(502, "upstream_error", "The mail provider returned an unexpected response");
  }
}

/** Verify the bearer token or the httpOnly session cookie, then load the user. */
export async function requireAuth(request: Request, deps: Deps): Promise<AuthUser> {
  const match = /^Bearer\s+(.+)$/.exec(request.headers.get("authorization") ?? "");
  const token = match?.[1] ?? readSessionCookie(request);
  if (token === undefined || token === null || token.length === 0) {
    throw unauthorized();
  }
  const claims = await verifySession(deps.env, token);
  const user = await deps.users.getUserById(Number(claims.sub));
  if (user === null) {
    throw unauthorized();
  }
  // Admin status is read from the store on every request and never trusted from
  // the token, so revoking it takes effect on the user's next request.
  return { userId: user.id, username: user.username, isAdmin: user.isAdmin };
}

export function requireAdmin(user: AuthUser): void {
  if (!user.isAdmin) throw forbidden();
}

export function unauthorized(): ApiError {
  return new ApiError(401, "unauthorized", "Authentication required");
}

export function forbidden(): ApiError {
  return new ApiError(403, "forbidden", "Administrator access required");
}

export function userNotFound(): ApiError {
  return new ApiError(404, "user_not_found", "No such user");
}

export function invalidCredentials(): ApiError {
  return new ApiError(401, "unauthorized", "Invalid username or password");
}

/** Prefer the platform-set client address, then the first forwarded hop. */
export function clientAddress(request: Request): string {
  const real = request.headers.get("x-real-ip");
  if (real !== null && real.length > 0) return real.trim();
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded !== null && forwarded.length > 0) {
    return forwarded.split(",")[0].trim();
  }
  return "unknown";
}

export function domainOf(address: string): string {
  const at = address.lastIndexOf("@");
  return at === -1 ? "" : address.slice(at + 1).toLowerCase();
}

/** The public user shape. It never carries the password hash. */
export function publicUser(user: UserRow): {
  id: number;
  username: string;
  isAdmin: boolean;
  createdAt: string;
} {
  return {
    id: user.id,
    username: user.username,
    isAdmin: user.isAdmin,
    createdAt: user.createdAt,
  };
}

/** Parse a positive integer path id; anything else is a malformed request. */
export function parseUserId(raw: string | undefined): number {
  if (raw === undefined || !/^[0-9]+$/.test(raw)) {
    throw new ApiError(400, "invalid_request", "A valid user id is required");
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new ApiError(400, "invalid_request", "A valid user id is required");
  }
  return value;
}