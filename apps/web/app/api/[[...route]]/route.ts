import { createApp, createDeps, type Deps } from "@nullinbox/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The Hono app is built once per process. Dependencies are built on the first
 * request, so a missing environment variable fails that request with a safe
 * `config_error` instead of breaking module load. See docs/SERVER.md.
 */
let cachedApp: ReturnType<typeof createApp> | undefined;

function getApp(): ReturnType<typeof createApp> {
  if (cachedApp === undefined) {
    let deps: Deps | undefined;
    cachedApp = createApp(() => {
      if (deps === undefined) {
        deps = createDeps(process.env);
      }
      return deps;
    });
  }
  return cachedApp;
}

/**
 * The Hono app uses root-relative routes (`/auth/login`, `/mail/send`). Next
 * mounts this handler at `/api`, so strip the prefix before dispatch.
 */
function internalRequest(request: Request): Request {
  const url = new URL(request.url);
  url.pathname = url.pathname.replace(/^\/api/, "") || "/";

  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  const init: RequestInit & { duplex?: "half" } = {
    method: request.method,
    headers: request.headers,
    body: hasBody ? request.body : undefined,
    duplex: "half",
  };

  return new Request(url, init);
}

async function handle(request: Request): Promise<Response> {
  return getApp().fetch(internalRequest(request));
}

export {
  handle as DELETE,
  handle as GET,
  handle as HEAD,
  handle as OPTIONS,
  handle as PATCH,
  handle as POST,
  handle as PUT,
};