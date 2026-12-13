import { NextResponse, type NextRequest } from "next/server";

import { loginPost, meGet } from "@/lib/server/handlers";
import { errorResponse, json } from "@/lib/server/http";
import { getDeps } from "@/lib/server/runtime";
import { SESSION_COOKIE, sessionCookieOptions } from "@/lib/server/session-cookie";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const DEFAULT_MAX_AGE_SECONDS = 12 * 60 * 60;

/** Cookie lifetime from the login response, with a 12 hour fallback. */
function maxAgeFrom(expiresAt: unknown): number {
  if (typeof expiresAt !== "string") return DEFAULT_MAX_AGE_SECONDS;
  const remaining = Date.parse(expiresAt) - Date.now();
  if (!Number.isFinite(remaining)) return DEFAULT_MAX_AGE_SECONDS;
  return Math.max(1, Math.floor(remaining / 1000));
}

/**
 * Log in. Runs the same login handler as `POST /api/auth/login`, then sets the
 * signed token in an httpOnly cookie. The response carries the auth status and
 * never the token.
 */
export async function POST(request: NextRequest): Promise<Response> {
  let deps;
  try {
    deps = getDeps();
  } catch (error) {
    return errorResponse(error, undefined);
  }

  const response = await loginPost(request, deps);
  if (!response.ok) {
    return response;
  }

  let payload: {
    token?: unknown;
    domain?: unknown;
    isAdmin?: unknown;
    expiresAt?: unknown;
    username?: unknown;
  };
  try {
    payload = (await response.json()) as typeof payload;
  } catch {
    return json({ error: { code: "unexpected_error", message: "Malformed login response" } }, 502);
  }
  if (typeof payload.token !== "string" || typeof payload.domain !== "string") {
    return json({ error: { code: "unexpected_error", message: "Malformed login response" } }, 502);
  }

  const result = NextResponse.json({
    authenticated: true,
    domain: payload.domain,
    isAdmin: payload.isAdmin === true,
    username: typeof payload.username === "string" ? payload.username : undefined,
  });
  result.cookies.set(
    SESSION_COOKIE,
    payload.token,
    sessionCookieOptions(maxAgeFrom(payload.expiresAt)),
  );
  return result;
}

/**
 * Report the current session. A missing or invalid cookie is reported as
 * logged out, never as an error, so the shell can render the login screen.
 */
export async function GET(request: NextRequest): Promise<Response> {
  if (request.cookies.get(SESSION_COOKIE)?.value === undefined) {
    return NextResponse.json({ authenticated: false, domain: null, isAdmin: false });
  }

  let deps;
  try {
    deps = getDeps();
  } catch (error) {
    return errorResponse(error, undefined);
  }

  const response = await meGet(request, deps);
  if (response.status === 401) {
    const result = NextResponse.json({
      authenticated: false,
      domain: null,
      isAdmin: false,
    });
    result.cookies.set(SESSION_COOKIE, "", sessionCookieOptions(0));
    return result;
  }
  if (!response.ok) {
    return json(
      { error: { code: "unexpected_error", message: "Could not read the session" } },
      502,
    );
  }

  let isAdmin = false;
  let username: string | undefined;
  try {
    const data = (await response.json()) as { isAdmin?: unknown; username?: unknown };
    isAdmin = data.isAdmin === true;
    username = typeof data.username === "string" ? data.username : undefined;
  } catch {
    isAdmin = false;
  }

  let domain: string | null = null;
  try {
    domain = deps.env.domain;
  } catch {
    domain = null;
  }

  return NextResponse.json({ authenticated: true, domain, isAdmin, username });
}

/** Log out. Clears the cookie; the native bearer path is unaffected. */
export async function DELETE(): Promise<Response> {
  const result = new NextResponse(null, { status: 204 });
  result.cookies.set(SESSION_COOKIE, "", sessionCookieOptions(0));
  return result;
}