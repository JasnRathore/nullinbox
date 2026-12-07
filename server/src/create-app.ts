import { Hono, type Context } from "hono";
import { createMiddleware } from "hono/factory";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { z } from "zod";
import { ApiError, ConfigError, UpstreamError } from "./errors.js";
import {
  equalizeTiming,
  MAX_PASSWORD_BYTES,
  passwordWithinLimit,
  verifyPassword,
} from "./password.js";
import { collectSecrets, containsSecret, redactSecrets } from "./secrets.js";
import { signSession, verifySession } from "./token.js";
import type { Deps, Json, SendInput } from "./types.js";

type GetDeps = () => Deps;
type AppEnv = { Variables: { userId: number } };

const RECEIVING_DEFAULT_LIMIT = 100;
const RECEIVING_MAX_LIMIT = 100;
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_CONTENT_CHARS = 1_000_000;

const loginSchema = z.object({
  username: z.string().min(1).max(200),
  password: z
    .string()
    .min(1)
    .max(1000)
    .refine(
      passwordWithinLimit,
      `must be at most ${MAX_PASSWORD_BYTES} bytes`,
    ),
});

const sendSchema = z.object({
  from: z.email(),
  to: z.union([z.email(), z.array(z.email()).min(1).max(50)]),
  subject: z
    .string()
    .max(998)
    .refine(
      (value) => !/[\u0000-\u001f\u007f]/.test(value),
      "must not contain control characters",
    ),
  html: z.string().min(1).max(MAX_CONTENT_CHARS),
  text: z.string().max(MAX_CONTENT_CHARS).optional(),
});

/**
 * Build the Hono app.
 *
 * `getDeps` is called per request and may throw `ConfigError`; that is mapped
 * to a safe 500 by the error handler. Tests pass a factory that returns fakes.
 */
export function createApp(getDeps: GetDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  app.get("/health", async (c) => {
    const { users } = getDeps();
    try {
      await users.ping();
    } catch {
      return c.json({ status: "error", turso: "unavailable" }, 503);
    }
    return c.json({ status: "ok", turso: "ok" });
  });

  app.post("/auth/login", async (c) => {
    const deps = getDeps();
    const parsed = loginSchema.safeParse(await readJson(c));
    if (!parsed.success) {
      throw new ApiError(400, "invalid_request", "username and password are required");
    }
    const { username, password } = parsed.data;
    const throttleKeys = [
      `ip:${clientAddress(c)}`,
      `user:${username.toLowerCase()}`,
    ];

    if (!throttleKeys.every((key) => deps.throttle.check(key))) {
      throw new ApiError(429, "too_many_attempts", "Too many login attempts. Try again later.");
    }
    // Reserve the attempt before any await, so concurrent tries cannot all pass
    // the check before a failure is recorded. A success clears the reservation.
    throttleKeys.forEach((key) => deps.throttle.fail(key));

    const user = await deps.users.getUserByUsername(username);
    if (user === null) {
      await equalizeTiming(password);
      throw invalidCredentials();
    }

    const ok = await verifyPassword(password, user.passwordHash);
    if (!ok) {
      throw invalidCredentials();
    }

    throttleKeys.forEach((key) => deps.throttle.reset(key));
    const { token, expiresAt } = await signSession(deps.env, user.id);
    return c.json({ token, expiresAt, domain: deps.env.domain });
  });

  const requireAuth = createMiddleware<AppEnv>(async (c, next) => {
    const deps = getDeps();
    const match = /^Bearer\s+(.+)$/.exec(c.req.header("Authorization") ?? "");
    if (!match) {
      throw unauthorized();
    }
    const claims = await verifySession(deps.env, match[1]);
    const user = await deps.users.getUserById(Number(claims.sub));
    if (user === null) {
      throw unauthorized();
    }
    c.set("userId", user.id);
    await next();
  });

  app.use("/mail/*", requireAuth);

  app.get("/mail/receiving", async (c) => {
    const deps = getDeps();
    const limit = parseLimit(c.req.query("limit"));
    const after = c.req.query("after");
    const page = await deps.resend.listReceiving({ limit, after });
    assertNoSecretLeak(page, collectSecrets(deps.env));
    return c.json(page);
  });

  app.get("/mail/receiving/:id", async (c) => {
    const deps = getDeps();
    const id = c.req.param("id");
    if (id.length === 0) {
      throw new ApiError(400, "invalid_request", "A message id is required");
    }
    const message = await deps.resend.getReceiving(id);
    assertNoSecretLeak(message, collectSecrets(deps.env));
    return c.json(message);
  });

  app.post("/mail/send", async (c) => {
    const deps = getDeps();
    const parsed = sendSchema.safeParse(await readJson(c));
    if (!parsed.success) {
      throw new ApiError(
        400,
        "invalid_request",
        "from, to, subject, and html are required and must be well formed",
      );
    }
    const input: SendInput = parsed.data;
    if (domainOf(input.from) !== deps.env.domain) {
      throw new ApiError(400, "invalid_request", "The from address must be on the configured domain");
    }
    const receipt = await deps.resend.sendEmail(input);
    assertNoSecretLeak(receipt, collectSecrets(deps.env));
    return c.json(receipt);
  });

  app.notFound((c) =>
    c.json({ error: { code: "not_found", message: "Not found" } }, 404),
  );

  app.onError((error, c) => {
    let secrets: string[] = [];
    try {
      secrets = collectSecrets(getDeps().env);
    } catch {
      secrets = [];
    }
    return handleError(error, c, secrets);
  });

  return app;
}

/** Reject a proxied payload that somehow carries a server-side secret. */
function assertNoSecretLeak(payload: Json, secrets: readonly string[]): void {
  if (containsSecret(JSON.stringify(payload) ?? "", secrets)) {
    throw new ApiError(502, "upstream_error", "The mail provider returned an unexpected response");
  }
}

function handleError(error: unknown, c: Context, secrets: readonly string[]): Response {
  if (error instanceof ApiError) {
    return c.json(
      { error: { code: error.code, message: error.message } },
      error.status as ContentfulStatusCode,
    );
  }
  if (error instanceof ConfigError) {
    return c.json(
      { error: { code: "config_error", message: error.message } },
      500,
    );
  }
  if (error instanceof UpstreamError) {
    return upstreamError(error, c, secrets);
  }
  // Do not log the error object: it may carry upstream details. A generic line
  // keeps the signal without risking a secret or a credential-bearing URL.
  console.error("Unhandled server error");
  return c.json(
    { error: { code: "internal_error", message: "Internal server error" } },
    500,
  );
}

function upstreamError(
  error: UpstreamError,
  c: Context,
  secrets: readonly string[],
): Response {
  const { status, body } = error;
  if (status === 0) {
    return c.json({ error: { code: "upstream_unavailable", message: "The mail provider is unavailable" } }, 503);
  }
  if (status === 429) {
    return c.json({ error: { code: "rate_limited", message: "The mail provider rate limit was reached" } }, 429);
  }
  if (status === 404) {
    return c.json({ error: { code: "not_found", message: "Not found" } }, 404);
  }
  if (status === 401 || status === 403 || status >= 500) {
    return c.json({ error: { code: "upstream_error", message: "The mail provider rejected the request" } }, 502);
  }
  const upstream = upstreamMessage(body);
  const message =
    upstream !== null && !containsSecret(upstream, secrets)
      ? redactSecrets(upstream, secrets)
      : null;
  return c.json(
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
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return null;
  }
  const message = (body as Record<string, unknown>).message;
  if (typeof message === "string" && message.length > 0 && message.length <= 300) {
    return message;
  }
  return null;
}

async function readJson(c: Context): Promise<unknown> {
  const text = await readBodyText(c, MAX_BODY_BYTES);
  if (text.length === 0) {
    return null;
  }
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
async function readBodyText(c: Context, limit: number): Promise<string> {
  const declared = Number(c.req.header("content-length") ?? "");
  if (Number.isFinite(declared) && declared > limit) {
    throw new ApiError(413, "payload_too_large", "The request body is too large");
  }

  const body = c.req.raw.body;
  if (body === null) {
    return "";
  }

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    if (value === undefined) {
      continue;
    }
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

function parseLimit(raw: string | undefined): number {
  if (raw === undefined || raw === "") {
    return RECEIVING_DEFAULT_LIMIT;
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    return RECEIVING_DEFAULT_LIMIT;
  }
  return Math.min(value, RECEIVING_MAX_LIMIT);
}

function clientAddress(c: Context): string {
  // Prefer the platform-set client address. Vercel supplies x-real-ip and
  // appends to x-forwarded-for; the per-username throttle bucket covers a
  // spoofed or shared address either way.
  const real = c.req.header("x-real-ip");
  if (real !== undefined && real.length > 0) {
    return real.trim();
  }
  const forwarded = c.req.header("x-forwarded-for");
  if (forwarded !== undefined && forwarded.length > 0) {
    return forwarded.split(",")[0].trim();
  }
  return "unknown";
}

function domainOf(address: string): string {
  const at = address.lastIndexOf("@");
  return at === -1 ? "" : address.slice(at + 1).toLowerCase();
}

function unauthorized(): ApiError {
  return new ApiError(401, "unauthorized", "Authentication required");
}

function invalidCredentials(): ApiError {
  return new ApiError(401, "unauthorized", "Invalid username or password");
}
