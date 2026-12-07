import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { config } from "dotenv";
import app from "./index.js";

// Load the repository-root `.env` for local runs. On Vercel the platform
// supplies the environment and this file is absent.
const here = dirname(fileURLToPath(import.meta.url));
config({ path: resolve(here, "../../.env"), quiet: true });

const port = Number(process.env.PORT ?? 8787);

serve({ fetch: app.fetch, port }, (info) => {
  console.log(`nullinbox server listening on http://localhost:${info.port}`);
});
