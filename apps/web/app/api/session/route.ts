import { NextResponse, type NextRequest } from "next/server";

import { callHono, getEnv, SESSION_COOKIE } from "@/lib/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const DEFAULT_MAX_AGE_SECONDS = 12 * 60 * 60;

const cookieOptions = (maxAge: number) => ({
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax" as const,
  path: "/",
  maxAge,
});

/** Cookie lifetime from the login response, with a 12 hour fallback. */
function maxAgeFrom(expiresAt: unknown): number {
  if (typeof expiresAt !== "string") return DEFAULT_MAX_AGE_SECONDS;
  const remaining = Date.parse(expiresAt) - Date.now();
  if (!Number.isFinite(remaining)) return DEFAULT_MAX_AGE_SECONDS;
  return Math.max(1, Math.floor(remaining / 1000));
}

/** Forward the Hono error body and status without a token. */
async function forwardError(response: Response): Promise<NextResponse> {
  const body = await response.text();
  return new NextResponse(body, {
    status: response.status,
    headers: {
      "content-type": response.headers.get("content-type") ?? "application/json",
    },
  });
}

/**
 * Log in. Calls the Hono login, then sets the signed token in an httpOnly
 * cookie. The response carries the auth status and never the token.
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  let body: { username?: unknown; password?: unknown };
  try {
    body = (await request.json()) as { username?: unknown; password?: unknown };
  } catch {
    body = {};
  }

  const response = await callHono("/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      username: typeof body.username === "string" ? body.username : "",
      password: typeof body.password === "string" ? body.password : "",
    }),
  });

  if (!response.ok) {
    return forwardError(response);
  }

  let payload: {
    token?: unknown;
    domain?: unknown;
    isAdmin?: unknown;
    expiresAt?: unknown;
  };
  try {
    payload = (await response.json()) as typeof payload;
  } catch {
    return NextResponse.json(
      { error: { code: "unexpected_error", message: "Malformed login response" } },
      { status: 502 },
    );
  }

  if (typeof payload.token !== "string" || typeof payload.domain !== "string") {
    return NextResponse.json(
      { error: { code: "unexpected_error", message: "Malformed login response" } },
      { status: 502 },
    );
  }

  const result = NextResponse.json({
    authenticated: true,
    domain: payload.domain,
    isAdmin: payload.isAdmin === true,
  });
  result.cookies.set(
    SESSION_COOKIE,
    payload.token,
    cookieOptions(maxAgeFrom(payload.expiresAt)),
  );
  return result;
}

/**
 * Report the current session. A missing or invalid cookie is reported as
 * logged out, never as an error, so the shell can render the login screen.
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  const token = request.cookies.get(SESSION_COOKIE)?.value;
  if (token === undefined || token.length === 0) {
    return NextResponse.json({
      authenticated: false,
      domain: null,
      isAdmin: false,
    });
  }

  const me = await callHono("/auth/me", {
    headers: { authorization: `Bearer ${token}` },
  });

  if (me.status === 401) {
    const result = NextResponse.json({
      authenticated: false,
      domain: null,
      isAdmin: false,
    });
    result.cookies.set(SESSION_COOKIE, "", cookieOptions(0));
    return result;
  }

  if (!me.ok) {
    return NextResponse.json(
      { error: { code: "unexpected_error", message: "Could not read the session" } },
      { status: 502 },
    );
  }

  let isAdmin = false;
  try {
    const data = (await me.json()) as { isAdmin?: unknown };
    isAdmin = data.isAdmin === true;
  } catch {
    isAdmin = false;
  }

  let domain: string | null = null;
  try {
    domain = getEnv().domain;
  } catch {
    domain = null;
  }

  return NextResponse.json({ authenticated: true, domain, isAdmin });
}

/** Log out. Clears the cookie; the native bearer path is unaffected. */
export async function DELETE(): Promise<NextResponse> {
  const result = new NextResponse(null, { status: 204 });
  result.cookies.set(SESSION_COOKIE, "", cookieOptions(0));
  return result;
}