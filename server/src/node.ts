import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { config } from "dotenv";
import { createApp } from "./create-app";
import { createDeps } from "./deps";
import type { Deps } from "./types";

// Optional API-only runner for local work on the Hono routes. The deployable is
// the Next.js app in `apps/web`, which mounts the same app at `/api`.
const here = dirname(fileURLToPath(import.meta.url));
config({ path: resolve(here, "../../.env"), quiet: true });

let cached: Deps | undefined;
function deps(): Deps {
  if (cached === undefined) {
    cached = createDeps(process.env);
  }
  return cached;
}

const app = createApp(deps);
const port = Number(process.env.PORT ?? 8787);

serve({ fetch: app.fetch, port }, (info) => {
  console.log(`nullinbox API listening on http://localhost:${info.port}`);
});