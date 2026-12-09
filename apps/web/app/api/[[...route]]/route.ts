import { honoFetch } from "@/lib/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Mount the Hono app at `/api`. `honoFetch` strips the prefix, adds the bearer
 * token from the httpOnly session cookie when needed, and dispatches. The
 * app and its dependencies are built lazily, so a missing environment variable
 * fails one request with a safe `config_error` instead of breaking module load.
 */
async function handle(request: Request): Promise<Response> {
  return honoFetch(request);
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