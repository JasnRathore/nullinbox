import { createUserStore } from "./db";
import { parseEnv, type EnvSource } from "./env";
import { createMailStore } from "./mail-db";
import { createResendClient } from "./resend";
import { createLoginThrottle } from "./throttle";
import type { Deps } from "./types";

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
    mail: createMailStore(env),
    resend: createResendClient(env, fetchImpl),
    throttle: createLoginThrottle(),
  };
}
