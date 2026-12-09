import { z } from "zod";

import { ApiError } from "./errors";
import {
  assertNoSecretLeak,
  clientAddress,
  domainOf,
  forbidden,
  invalidCredentials,
  json,
  parseUserId,
  publicUser,
  readJson,
  requireAdmin,
  requireAuth,
  unauthorized,
  userNotFound,
  errorResponse,
} from "./http";
import {
  equalizeTiming,
  hashPassword,
  MAX_PASSWORD_BYTES,
  passwordWithinLimit,
  verifyPassword,
} from "./password";
import { collectSecrets } from "./secrets";
import { signSession } from "./token";
import type { Deps, SendInput } from "./types";

export type RouteHandler = (
  request: Request,
  deps: Deps,
  params: Record<string, string>,
) => Promise<Response>;

const RECEIVING_DEFAULT_LIMIT = 100;
const RECEIVING_MAX_LIMIT = 100;
const MAX_CONTENT_CHARS = 1_000_000;

const passwordField = z
  .string()
  .min(1)
  .max(1000)
  .refine(passwordWithinLimit, `must be at most ${MAX_PASSWORD_BYTES} bytes`);

const loginSchema = z.object({
  username: z.string().min(1).max(200),
  password: passwordField,
});

const createUserSchema = z.object({
  username: z.string().min(1).max(200),
  password: passwordField,
  isAdmin: z.boolean().optional(),
});

const setAdminSchema = z.object({
  isAdmin: z.boolean(),
});

const setPasswordSchema = z.object({
  password: passwordField,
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

/** Run a handler body and map any thrown error to the error envelope. */
async function guard(fn: () => Promise<Response>, deps: Deps): Promise<Response> {
  try {
    return await fn();
  } catch (error) {
    return errorResponse(error, deps);
  }
}

function parseLimit(raw: string | null): number {
  if (raw === null || raw === "") return RECEIVING_DEFAULT_LIMIT;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) return RECEIVING_DEFAULT_LIMIT;
  return Math.min(value, RECEIVING_MAX_LIMIT);
}

export function healthGet(_request: Request, deps: Deps): Promise<Response> {
  return guard(async () => {
    try {
      await deps.users.ping();
    } catch {
      return json({ status: "error", turso: "unavailable" }, 503);
    }
    return json({ status: "ok", turso: "ok" });
  }, deps);
}

export function loginPost(request: Request, deps: Deps): Promise<Response> {
  return guard(async () => {
    const parsed = loginSchema.safeParse(await readJson(request));
    if (!parsed.success) {
      throw new ApiError(400, "invalid_request", "username and password are required");
    }
    const { username, password } = parsed.data;
    const throttleKeys = [`ip:${clientAddress(request)}`, `user:${username.toLowerCase()}`];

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
    return json({
      token,
      expiresAt,
      domain: deps.env.domain,
      isAdmin: user.isAdmin,
    });
  }, deps);
}

export function meGet(request: Request, deps: Deps): Promise<Response> {
  return guard(async () => {
    const user = await requireAuth(request, deps);
    return json({ id: user.userId, username: user.username, isAdmin: user.isAdmin });
  }, deps);
}

export function receivingListGet(request: Request, deps: Deps): Promise<Response> {
  return guard(async () => {
    await requireAuth(request, deps);
    const url = new URL(request.url);
    const limit = parseLimit(url.searchParams.get("limit"));
    const after = url.searchParams.get("after") ?? undefined;
    const page = await deps.resend.listReceiving({ limit, after });
    assertNoSecretLeak(page, collectSecrets(deps.env));
    return json(page);
  }, deps);
}

export function receivingGet(
  request: Request,
  deps: Deps,
  params: Record<string, string>,
): Promise<Response> {
  return guard(async () => {
    await requireAuth(request, deps);
    const id = params.id ?? "";
    if (id.length === 0) {
      throw new ApiError(400, "invalid_request", "A message id is required");
    }
    const message = await deps.resend.getReceiving(id);
    assertNoSecretLeak(message, collectSecrets(deps.env));
    return json(message);
  }, deps);
}

export function sendPost(request: Request, deps: Deps): Promise<Response> {
  return guard(async () => {
    await requireAuth(request, deps);
    const parsed = sendSchema.safeParse(await readJson(request));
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
    return json(receipt);
  }, deps);
}

export function adminListUsersGet(request: Request, deps: Deps): Promise<Response> {
  return guard(async () => {
    const user = await requireAuth(request, deps);
    requireAdmin(user);
    const users = await deps.users.listUsers();
    return json({ users: users.map(publicUser) });
  }, deps);
}

export function adminCreateUserPost(request: Request, deps: Deps): Promise<Response> {
  return guard(async () => {
    const actor = await requireAuth(request, deps);
    requireAdmin(actor);
    const parsed = createUserSchema.safeParse(await readJson(request));
    if (!parsed.success) {
      throw new ApiError(
        400,
        "invalid_request",
        "username and password are required and must be well formed",
      );
    }
    const { username, password, isAdmin } = parsed.data;
    if ((await deps.users.getUserByUsername(username)) !== null) {
      throw new ApiError(409, "username_taken", "That username is already taken");
    }
    const created = await deps.users.createUser(
      username,
      await hashPassword(password),
      isAdmin ?? false,
    );
    return json(publicUser(created), 201);
  }, deps);
}

export function adminSetAdminPatch(
  request: Request,
  deps: Deps,
  params: Record<string, string>,
): Promise<Response> {
  return guard(async () => {
    const actor = await requireAuth(request, deps);
    requireAdmin(actor);
    const id = parseUserId(params.id);
    const parsed = setAdminSchema.safeParse(await readJson(request));
    if (!parsed.success) {
      throw new ApiError(400, "invalid_request", "isAdmin must be a boolean");
    }
    if (id === actor.userId && !parsed.data.isAdmin) {
      throw new ApiError(
        400,
        "cannot_demote_self",
        "An administrator cannot revoke their own admin access",
      );
    }
    const updated = await deps.users.setAdmin(id, parsed.data.isAdmin);
    if (updated === null) {
      throw userNotFound();
    }
    return json(publicUser(updated));
  }, deps);
}

export function adminResetPasswordPost(
  request: Request,
  deps: Deps,
  params: Record<string, string>,
): Promise<Response> {
  return guard(async () => {
    const actor = await requireAuth(request, deps);
    requireAdmin(actor);
    const id = parseUserId(params.id);
    const parsed = setPasswordSchema.safeParse(await readJson(request));
    if (!parsed.success) {
      throw new ApiError(400, "invalid_request", "password is required and must be well formed");
    }
    const updated = await deps.users.setPassword(id, await hashPassword(parsed.data.password));
    if (!updated) {
      throw userNotFound();
    }
    return new Response(null, { status: 204 });
  }, deps);
}

export function adminDeleteUserDelete(
  request: Request,
  deps: Deps,
  params: Record<string, string>,
): Promise<Response> {
  return guard(async () => {
    const actor = await requireAuth(request, deps);
    requireAdmin(actor);
    const id = parseUserId(params.id);
    if (id === actor.userId) {
      throw new ApiError(
        400,
        "cannot_delete_self",
        "An administrator cannot delete their own account",
      );
    }
    if (!(await deps.users.deleteUserById(id))) {
      throw userNotFound();
    }
    return new Response(null, { status: 204 });
  }, deps);
}

export interface RouteDefinition {
  method: string;
  pattern: string;
  handler: RouteHandler;
}

/**
 * The route table. The Next.js route files call these handlers, and the offline
 * tests dispatch through the table so a test exercises the same mapping.
 */
export const ROUTES: RouteDefinition[] = [
  { method: "GET", pattern: "/health", handler: healthGet },
  { method: "POST", pattern: "/auth/login", handler: loginPost },
  { method: "GET", pattern: "/auth/me", handler: meGet },
  { method: "GET", pattern: "/mail/receiving", handler: receivingListGet },
  { method: "GET", pattern: "/mail/receiving/:id", handler: receivingGet },
  { method: "POST", pattern: "/mail/send", handler: sendPost },
  { method: "GET", pattern: "/admin/users", handler: adminListUsersGet },
  { method: "POST", pattern: "/admin/users", handler: adminCreateUserPost },
  { method: "PATCH", pattern: "/admin/users/:id", handler: adminSetAdminPatch },
  { method: "POST", pattern: "/admin/users/:id/password", handler: adminResetPasswordPost },
  { method: "DELETE", pattern: "/admin/users/:id", handler: adminDeleteUserDelete },
];

/** Match a method and path against the route table, returning its params. */
export function matchRoute(
  method: string,
  pathname: string,
): { handler: RouteHandler; params: Record<string, string> } | null {
  const segments = pathname.split("/").filter((part) => part.length > 0);
  for (const route of ROUTES) {
    if (route.method !== method.toUpperCase()) continue;
    const pattern = route.pattern.split("/").filter((part) => part.length > 0);
    if (pattern.length !== segments.length) continue;
    const params: Record<string, string> = {};
    let matched = true;
    for (let i = 0; i < pattern.length; i += 1) {
      const part = pattern[i];
      if (part.startsWith(":")) {
        params[part.slice(1)] = decodeURIComponent(segments[i]);
      } else if (part !== segments[i]) {
        matched = false;
        break;
      }
    }
    if (matched) return { handler: route.handler, params };
  }
  return null;
}

/** Dispatch a request through the route table. Used by the offline tests. */
export async function dispatch(
  request: Request,
  deps: Deps,
): Promise<Response> {
  const url = new URL(request.url);
  const match = matchRoute(request.method, url.pathname);
  if (match === null) {
    return json({ error: { code: "not_found", message: "Not found" } }, 404);
  }
  return match.handler(request, deps, match.params);
}

export { forbidden, unauthorized };