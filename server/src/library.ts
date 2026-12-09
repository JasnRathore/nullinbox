/**
 * The public surface of the server package. The Next.js app mounts `createApp`
 * at `/api` and builds dependencies from `process.env` with `createDeps`.
 *
 * Keep this file free of runtime side effects. It must not start a server or
 * read the environment at import time.
 */
export { createApp } from "./create-app";
export { createDeps } from "./deps";
export { parseEnv } from "./env";
export type { Deps, Env } from "./types";