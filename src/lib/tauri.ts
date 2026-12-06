import { invoke } from "@tauri-apps/api/core";

/**
 * Typed wrappers over the Tauri command surface. Every command returns
 * `Result<T, CmdError>`, so a failed call rejects with a `CmdError`. See
 * docs/ARCHITECTURE.md, "Tauri command surface".
 */

/** The wire shape of a command failure. */
export interface CmdError {
  code: string;
  message: string;
}

/** Where the effective API key and domain come from. */
export type ConfigSource = "env" | "sqlite";

export interface SetupStatus {
  configured: boolean;
  domain: string | null;
  configSource: ConfigSource;
}

export function getSetupStatus(): Promise<SetupStatus> {
  return invoke<SetupStatus>("get_setup_status");
}

export function saveConfig(apiKey: string, domain: string): Promise<void> {
  return invoke<void>("save_config", { apiKey, domain });
}
