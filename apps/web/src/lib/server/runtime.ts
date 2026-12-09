import { createDeps } from "./deps";
import type { Deps } from "./types";

let cached: Deps | undefined;

/**
 * The server dependencies, built once per process from the environment. A
 * missing or invalid value fails one request with a safe `config_error` instead
 * of breaking module load.
 */
export function getDeps(): Deps {
  if (cached === undefined) {
    cached = createDeps(process.env);
  }
  return cached;
}