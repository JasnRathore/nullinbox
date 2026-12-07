import { createUserStore } from "./db.js";
import { parseEnv, type EnvSource } from "./env.js";
import { createResendClient } from "./resend.js";
import { createLoginThrottle } from "./throttle.js";
import type { Deps } from "./types.js";

/**
 * Wire the real dependencies from raw environment variables.
 *
 * `parseEnv` is the only place the environment is read, so a missing or
 * invalid value fails here with a `ConfigError` that names the variable and
 * never prints its value.
 */
export function createDeps(
  source: EnvSource,
  fetchImpl: typeof fetch = fetch,
): Deps {
  const env = parseEnv(source);
  return {
    env,
    users: createUserStore(env),
    resend: createResendClient(env, fetchImpl),
    throttle: createLoginThrottle(),
  };
}
