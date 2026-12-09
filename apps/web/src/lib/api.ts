import { createApp, createDeps, type Deps } from "@nullinbox/server";

/** The httpOnly session cookie the web app uses. */
export const SESSION_COOKIE = "ni_session";

let cachedApp: ReturnType<typeof createApp> | undefined;
let cachedDeps: Deps | undefined;

/** The server dependencies, built once from the environment. */
function deps(): Deps {
  if (cachedDeps === undefined) {
    cachedDeps = createDeps(process.env);
  }
  return cachedDeps;
}

/** The Hono app, built once per process. */
export function getApp(): ReturnType<typeof createApp> {
  if (cachedApp === undefined) {
    cachedApp = createApp(() => deps());
  }
  return cachedApp;
}

/** The validated API environment, including the mail domain. */
export function getEnv() {
  return deps().env;
}

/** Read the session token from the request cookie header. */
export function readSessionCookie(request: Request): string | null {
  const header = request.headers.get("cookie");
  if (header === null) return null;
  for (const part of header.split(";")) {
    const [name, ...value] = part.trim().split("=");
    if (name === SESSION_COOKIE) {
      const token = value.join("=");
      return token.length > 0 ? decodeURIComponent(token) : null;
    }
  }
  return null;
}

/**
 * Call the Hono app with a root-relative path. The path has no `/api` prefix
 * because this bypasses the Next route layer. Used by the session bridge.
 */
export async function callHono(
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const request = new Request(new URL(path, "http://internal.local"), init);
  return getApp().fetch(request);
}

/**
 * Forward a Next `/api` request to the Hono app. The `/api` prefix is stripped.
 * When the request has no bearer header, the httpOnly session cookie supplies
 * the token, so browser calls authenticate without JavaScript seeing it.
 */
export async function honoFetch(request: Request): Promise<Response> {
  const url = new URL(request.url);
  url.pathname = url.pathname.replace(/^\/api/, "") || "/";

  const headers = new Headers(request.headers);
  if (!headers.has("authorization")) {
    const token = readSessionCookie(request);
    if (token !== null) {
      headers.set("authorization", `Bearer ${token}`);
    }
  }

  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  const init: RequestInit & { duplex?: "half" } = {
    method: request.method,
    headers,
    body: hasBody ? request.body : undefined,
    duplex: "half",
  };

  return getApp().fetch(new Request(url, init));
}