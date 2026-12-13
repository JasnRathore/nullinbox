import { z } from "zod";
import { randomInt } from "node:crypto";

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
import { isLabelColor } from "./mail-db";
import {
  equalizeTiming,
  hashPassword,
  MAX_PASSWORD_BYTES,
  passwordWithinLimit,
  verifyPassword,
} from "./password";
import { collectSecrets } from "./secrets";
import { signSession } from "./token";
import { displayName, mintLocalPart } from "../web-client/mint";
import type { Deps, LabelColor, SendInput } from "./types";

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

const sendSchema = z
  .object({
    accountId: z.number().int().positive().optional(),
    from: z.email().optional(),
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
  })
  .refine((value) => value.accountId !== undefined || value.from !== undefined, {
    message: "accountId or from is required",
  });

const createLabelSchema = z.object({
  name: z.string().trim().min(1).max(60),
  color: z.string().optional(),
});

const messageLabelSchema = z.object({
  labelId: z.number().int().positive(),
});

const messagePatchSchema = z
  .object({
    isRead: z.boolean().optional(),
    isStarred: z.boolean().optional(),
    isArchived: z.boolean().optional(),
  })
  .refine(
    (value) =>
      value.isRead !== undefined ||
      value.isStarred !== undefined ||
      value.isArchived !== undefined,
    { message: "a change is required" },
  );

const draftSchema = z.object({
  accountId: z.number().int().positive(),
  toAddress: z.string().max(1000).optional().default(""),
  subject: z
    .string()
    .max(998)
    .refine((value) => !/[\u0000-\u001f\u007f]/.test(value), "must not contain control characters")
    .optional()
    .default(""),
  bodyText: z.string().max(MAX_CONTENT_CHARS).optional().default(""),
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
      username: user.username,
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

/** A positive integer route parameter, or a 400. */
function parseId(raw: string | undefined): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new ApiError(400, "invalid_request", "A valid id is required");
  }
  return value;
}

/** A uniform random number in [0,1) from the CSPRNG, for address minting. */
function secureRandom(): number {
  return randomInt(0, 2 ** 47) / 2 ** 47;
}

/** One page of a provider list response, narrowed without trusting its shape. */
function providerEntries(page: unknown): unknown[] {
  if (!isRecord(page) || !Array.isArray(page.data)) return [];
  return page.data;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizedRecipients(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim().toLowerCase());
}

export function accountsListGet(request: Request, deps: Deps): Promise<Response> {
  return guard(async () => {
    const user = await requireAuth(request, deps);
    await deps.mail.ensureSchema();
    return json({ accounts: await deps.mail.listAccounts(user.userId) });
  }, deps);
}

const MAX_MINT_ATTEMPTS = 5;

export function accountsCreatePost(request: Request, deps: Deps): Promise<Response> {
  return guard(async () => {
    const user = await requireAuth(request, deps);
    await deps.mail.ensureSchema();
    await deps.mail.ensureDefaultLabels(user.userId);

    for (let attempt = 0; attempt < MAX_MINT_ATTEMPTS; attempt += 1) {
      const localPart = mintLocalPart(secureRandom);
      const address = `${localPart}@${deps.env.domain}`;
      const account = await deps.mail.insertAccount(
        user.userId,
        address,
        displayName(localPart),
      );
      if (account !== null) return json(account, 201);
    }

    throw new ApiError(
      500,
      "mint_collision",
      `Could not mint a unique address after ${MAX_MINT_ATTEMPTS} attempts.`,
    );
  }, deps);
}

/** A minted local part: `adjective-noun-number`. */
const MINTED_LOCAL_PART = /^[a-z]+-[a-z]+-\d{1,3}$/;

/**
 * `POST /mail/accounts/import`: adopt an existing minted address on the
 * configured domain into the signed-in user's server-side accounts. Native
 * clients minted addresses on-device before server storage existed; this lets
 * them register those addresses so desktop, Android, and web share one account
 * list. Idempotent: an address already owned by the caller is returned as-is. A
 * different owner yields `address_taken`.
 */
export function accountsImportPost(request: Request, deps: Deps): Promise<Response> {
  return guard(async () => {
    const user = await requireAuth(request, deps);
    await deps.mail.ensureSchema();
    await deps.mail.ensureDefaultLabels(user.userId);

    const parsed = z
      .object({ address: z.string().min(3).max(320) })
      .safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      throw new ApiError(400, "invalid_request", "an address is required");
    }

    const address = parsed.data.address.trim().toLowerCase();
    const at = address.lastIndexOf("@");
    const localPart = at > 0 ? address.slice(0, at) : "";
    const domain = at > 0 ? address.slice(at + 1) : "";
    if (!MINTED_LOCAL_PART.test(localPart) || domain !== deps.env.domain.toLowerCase()) {
      throw new ApiError(
        400,
        "invalid_request",
        `address must be a minted address on ${deps.env.domain}`,
      );
    }

    const existing = await deps.mail.getAccountByAddress(user.userId, address);
    if (existing !== null) return json(existing, 200);

    const created = await deps.mail.insertAccount(user.userId, address, displayName(localPart));
    if (created === null) {
      throw new ApiError(409, "address_taken", "That address belongs to another user");
    }
    return json(created, 201);
  }, deps);
}

export function accountsDelete(
  request: Request,
  deps: Deps,
  params: Record<string, string>,
): Promise<Response> {
  return guard(async () => {
    const user = await requireAuth(request, deps);
    await deps.mail.ensureSchema();
    const id = parseId(params.id);
    if (!(await deps.mail.deleteAccount(user.userId, id))) {
      throw new ApiError(404, "account_not_found", "That account no longer exists");
    }
    return new Response(null, { status: 204 });
  }, deps);
}

export function messagesListGet(
  request: Request,
  deps: Deps,
  params: Record<string, string>,
): Promise<Response> {
  return guard(async () => {
    const user = await requireAuth(request, deps);
    await deps.mail.ensureSchema();
    const accountId = parseId(params.id);
    if ((await deps.mail.getAccount(user.userId, accountId)) === null) {
      throw new ApiError(404, "account_not_found", "That account no longer exists");
    }
    const raw = new URL(request.url).searchParams.get("mailbox");
    const mailbox =
      raw === "starred" || raw === "archive" || raw === "sent" ? raw : "inbox";
    return json({
      messages: await deps.mail.listMessages(user.userId, accountId, mailbox),
    });
  }, deps);
}

export function messageGet(
  request: Request,
  deps: Deps,
  params: Record<string, string>,
): Promise<Response> {
  return guard(async () => {
    const user = await requireAuth(request, deps);
    await deps.mail.ensureSchema();
    const message = await deps.mail.getMessage(user.userId, parseId(params.id));
    if (message === null) {
      throw new ApiError(404, "message_not_found", "That message no longer exists");
    }
    return json(message);
  }, deps);
}

export function messagePatch(
  request: Request,
  deps: Deps,
  params: Record<string, string>,
): Promise<Response> {
  return guard(async () => {
    const user = await requireAuth(request, deps);
    await deps.mail.ensureSchema();
    const parsed = messagePatchSchema.safeParse(await readJson(request));
    if (!parsed.success) {
      throw new ApiError(400, "invalid_request", "isRead, isStarred, or isArchived must be a boolean");
    }
    const id = parseId(params.id);
    const { isRead, isStarred, isArchived } = parsed.data;
    if (isRead !== undefined && !(await deps.mail.markRead(user.userId, id, isRead))) {
      throw new ApiError(404, "message_not_found", "That message no longer exists");
    }
    if (isStarred !== undefined && !(await deps.mail.setStarred(user.userId, id, isStarred))) {
      throw new ApiError(404, "message_not_found", "That message no longer exists");
    }
    if (isArchived !== undefined && !(await deps.mail.setArchived(user.userId, id, isArchived))) {
      throw new ApiError(404, "message_not_found", "That message no longer exists");
    }
    return new Response(null, { status: 204 });
  }, deps);
}

export function messageDelete(
  request: Request,
  deps: Deps,
  params: Record<string, string>,
): Promise<Response> {
  return guard(async () => {
    const user = await requireAuth(request, deps);
    await deps.mail.ensureSchema();
    if (!(await deps.mail.deleteMessage(user.userId, parseId(params.id)))) {
      throw new ApiError(404, "message_not_found", "That message no longer exists");
    }
    return new Response(null, { status: 204 });
  }, deps);
}

export function messageLabelPost(
  request: Request,
  deps: Deps,
  params: Record<string, string>,
): Promise<Response> {
  return guard(async () => {
    const user = await requireAuth(request, deps);
    await deps.mail.ensureSchema();
    const parsed = messageLabelSchema.safeParse(await readJson(request));
    if (!parsed.success) {
      throw new ApiError(400, "invalid_request", "labelId must be a positive integer");
    }
    const ok = await deps.mail.addMessageLabel(
      user.userId,
      parseId(params.id),
      parsed.data.labelId,
    );
    if (!ok) {
      throw new ApiError(404, "not_found", "That message or label no longer exists");
    }
    return new Response(null, { status: 204 });
  }, deps);
}

export function messageLabelDelete(
  request: Request,
  deps: Deps,
  params: Record<string, string>,
): Promise<Response> {
  return guard(async () => {
    const user = await requireAuth(request, deps);
    await deps.mail.ensureSchema();
    const ok = await deps.mail.removeMessageLabel(
      user.userId,
      parseId(params.id),
      parseId(params.labelId),
    );
    if (!ok) {
      throw new ApiError(404, "not_found", "That message or label no longer exists");
    }
    return new Response(null, { status: 204 });
  }, deps);
}

export function labelsListGet(request: Request, deps: Deps): Promise<Response> {
  return guard(async () => {
    const user = await requireAuth(request, deps);
    await deps.mail.ensureSchema();
    await deps.mail.ensureDefaultLabels(user.userId);
    return json({ labels: await deps.mail.listLabels(user.userId) });
  }, deps);
}

export function labelsCreatePost(request: Request, deps: Deps): Promise<Response> {
  return guard(async () => {
    const user = await requireAuth(request, deps);
    await deps.mail.ensureSchema();
    const parsed = createLabelSchema.safeParse(await readJson(request));
    if (!parsed.success) {
      throw new ApiError(400, "invalid_request", "A label name and colour are required");
    }
    let color: LabelColor = "grey";
    if (parsed.data.color !== undefined) {
      if (!isLabelColor(parsed.data.color)) {
        throw new ApiError(400, "invalid_request", "Unknown label colour");
      }
      color = parsed.data.color;
    }
    const label = await deps.mail.createLabel(user.userId, parsed.data.name, color);
    if (label === null) {
      throw new ApiError(409, "label_exists", "You already have a label with that name");
    }
    return json(label, 201);
  }, deps);
}

export function labelsDelete(
  request: Request,
  deps: Deps,
  params: Record<string, string>,
): Promise<Response> {
  return guard(async () => {
    const user = await requireAuth(request, deps);
    await deps.mail.ensureSchema();
    if (!(await deps.mail.deleteLabel(user.userId, parseId(params.id)))) {
      throw new ApiError(404, "label_not_found", "That label no longer exists");
    }
    return new Response(null, { status: 204 });
  }, deps);
}

const MAX_SYNC_PAGES = 50;

/**
 * Pull the provider's received-mail pages and store the messages addressed to
 * one of the signed-in user's accounts. The provider list is domain-wide, so
 * the recipient match is the tenant boundary: anything not addressed to one of
 * this user's accounts is dropped and never stored.
 */
export function syncPost(request: Request, deps: Deps): Promise<Response> {
  return guard(async () => {
    const user = await requireAuth(request, deps);
    await deps.mail.ensureSchema();
    const accounts = await deps.mail.listAccounts(user.userId);

    const changed = new Set<number>();
    let newMessages = 0;
    let after: string | undefined;

    for (let page = 0; page < MAX_SYNC_PAGES; page += 1) {
      const listing = await deps.resend.listReceiving({ limit: 100, after });
      const entries = providerEntries(listing);

      for (const entry of entries) {
        if (!isRecord(entry) || typeof entry.id !== "string" || entry.id.length === 0) {
          continue;
        }
        const id = entry.id;
        const recipients = normalizedRecipients(entry.to);
        const matched = accounts.find((account) =>
          recipients.includes(account.address.trim().toLowerCase()),
        );
        if (matched === undefined) continue;
        if (await deps.mail.isKnown(matched.id, id)) continue;

        const detail = await deps.resend.getReceiving(id);
        if (!isRecord(detail)) continue;
        assertNoSecretLeak(detail, collectSecrets(deps.env));
        if (await deps.mail.insertMessage(user.userId, matched.id, detail)) {
          newMessages += 1;
          changed.add(matched.id);
        }
      }

      const last = entries[entries.length - 1];
      after = isRecord(last) && typeof last.id === "string" ? last.id : undefined;
      if (!isRecord(listing) || listing.has_more !== true || after === undefined) {
        break;
      }
    }

    return json({ newMessages, accountIds: [...changed] });
  }, deps);
}

export function sendPost(request: Request, deps: Deps): Promise<Response> {
  return guard(async () => {
    const user = await requireAuth(request, deps);
    const parsed = sendSchema.safeParse(await readJson(request));
    if (!parsed.success) {
      throw new ApiError(
        400,
        "invalid_request",
        "accountId or from, to, subject, and html are required and must be well formed",
      );
    }

    await deps.mail.ensureSchema();
    let from: string;
    if (parsed.data.accountId !== undefined) {
      const account = await deps.mail.getAccount(user.userId, parsed.data.accountId);
      if (account === null) {
        throw new ApiError(404, "account_not_found", "That account no longer exists");
      }
      from = account.address;
    } else {
      from = parsed.data.from ?? "";
      // Server-owned accounts are the tenant boundary. A legacy native client
      // that has not moved its accounts to the server (none exist for the user)
      // keeps working from its local address list.
      const owned = await deps.mail.listAccounts(user.userId);
      if (
        owned.length > 0 &&
        !owned.some((account) => account.address.toLowerCase() === from.toLowerCase())
      ) {
        throw new ApiError(
          403,
          "from_not_owned",
          "That address is not one of your accounts",
        );
      }
    }

    if (domainOf(from) !== deps.env.domain) {
      throw new ApiError(400, "invalid_request", "The from address must be on the configured domain");
    }
    const input: SendInput = {
      from,
      to: parsed.data.to,
      subject: parsed.data.subject,
      html: parsed.data.html,
      text: parsed.data.text,
    };
    const receipt = await deps.resend.sendEmail(input);
    assertNoSecretLeak(receipt, collectSecrets(deps.env));

    // Keep a copy in the sender's Sent mailbox. A storage failure must not turn
    // a delivered message into a failed send.
    if (parsed.data.accountId !== undefined) {
      const recipients = Array.isArray(input.to) ? input.to : [input.to];
      try {
        await deps.mail.insertSent(user.userId, parsed.data.accountId, {
          resendEmailId: receipt.id,
          fromAddress: from,
          to: recipients,
          subject: input.subject,
          html: input.html,
          text: input.text,
          sentAt: new Date().toISOString(),
        });
      } catch {
        // Sent mail is best-effort.
      }
    }

    return json(receipt);
  }, deps);
}

export function draftsListGet(request: Request, deps: Deps): Promise<Response> {
  return guard(async () => {
    const user = await requireAuth(request, deps);
    await deps.mail.ensureSchema();
    return json({ drafts: await deps.mail.listDrafts(user.userId) });
  }, deps);
}

export function draftsCreatePost(request: Request, deps: Deps): Promise<Response> {
  return guard(async () => {
    const user = await requireAuth(request, deps);
    await deps.mail.ensureSchema();
    const parsed = draftSchema.safeParse(await readJson(request));
    if (!parsed.success) {
      throw new ApiError(400, "invalid_request", "A valid draft is required");
    }
    const saved = await deps.mail.saveDraft(user.userId, null, parsed.data);
    if (saved === null) {
      throw new ApiError(404, "account_not_found", "That account no longer exists");
    }
    return json(saved, 201);
  }, deps);
}

export function draftPatch(
  request: Request,
  deps: Deps,
  params: Record<string, string>,
): Promise<Response> {
  return guard(async () => {
    const user = await requireAuth(request, deps);
    await deps.mail.ensureSchema();
    const parsed = draftSchema.safeParse(await readJson(request));
    if (!parsed.success) {
      throw new ApiError(400, "invalid_request", "A valid draft is required");
    }
    const saved = await deps.mail.saveDraft(user.userId, parseId(params.id), parsed.data);
    if (saved === null) {
      throw new ApiError(404, "draft_not_found", "That draft no longer exists");
    }
    return json(saved);
  }, deps);
}

export function draftDelete(
  request: Request,
  deps: Deps,
  params: Record<string, string>,
): Promise<Response> {
  return guard(async () => {
    const user = await requireAuth(request, deps);
    await deps.mail.ensureSchema();
    if (!(await deps.mail.deleteDraft(user.userId, parseId(params.id)))) {
      throw new ApiError(404, "draft_not_found", "That draft no longer exists");
    }
    return new Response(null, { status: 204 });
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
    // The mail tables carry no database-level cascade to `users`, so remove
    // the user's mail before deleting the user. A failure here leaves the user
    // in place rather than orphaning their rows.
    await deps.mail.ensureSchema();
    await deps.mail.deleteUserData(id);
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
  { method: "POST", pattern: "/mail/sync", handler: syncPost },
  { method: "GET", pattern: "/mail/accounts", handler: accountsListGet },
  { method: "POST", pattern: "/mail/accounts", handler: accountsCreatePost },
  { method: "POST", pattern: "/mail/accounts/import", handler: accountsImportPost },
  { method: "DELETE", pattern: "/mail/accounts/:id", handler: accountsDelete },
  { method: "GET", pattern: "/mail/accounts/:id/messages", handler: messagesListGet },
  { method: "GET", pattern: "/mail/messages/:id", handler: messageGet },
  { method: "PATCH", pattern: "/mail/messages/:id", handler: messagePatch },
  { method: "DELETE", pattern: "/mail/messages/:id", handler: messageDelete },
  { method: "POST", pattern: "/mail/messages/:id/labels", handler: messageLabelPost },
  {
    method: "DELETE",
    pattern: "/mail/messages/:id/labels/:labelId",
    handler: messageLabelDelete,
  },
  { method: "GET", pattern: "/mail/labels", handler: labelsListGet },
  { method: "POST", pattern: "/mail/labels", handler: labelsCreatePost },
  { method: "DELETE", pattern: "/mail/labels/:id", handler: labelsDelete },
  { method: "GET", pattern: "/mail/drafts", handler: draftsListGet },
  { method: "POST", pattern: "/mail/drafts", handler: draftsCreatePost },
  { method: "PATCH", pattern: "/mail/drafts/:id", handler: draftPatch },
  { method: "DELETE", pattern: "/mail/drafts/:id", handler: draftDelete },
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