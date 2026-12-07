import { Hono } from "hono";
import { createApp } from "./create-app.js";
import { createDeps } from "./deps.js";
import type { Deps } from "./types.js";

/**
 * Vercel entry point. Vercel's Hono preset imports this module and serves the
 * default export. The preset also requires this entry file to import `hono`
 * itself, so the direct import and the `instanceof` guard are intentional.
 * Dependencies are built once, on the first request, from `process.env`, so a
 * missing variable fails that request with a safe `config_error` instead of
 * breaking module load.
 */
let cached: Deps | undefined;

function deps(): Deps {
  if (cached === undefined) {
    cached = createDeps(process.env);
  }
  return cached;
}

const app = createApp(deps);
if (!(app instanceof Hono)) {
  throw new Error("createApp did not return a Hono application");
}

export default app;
