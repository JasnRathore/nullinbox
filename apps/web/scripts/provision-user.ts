import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "dotenv";
import { createUserStore } from "../src/lib/server/db";
import { parseEnv } from "../src/lib/server/env";
import { hashPassword, MAX_PASSWORD_BYTES, passwordWithinLimit } from "../src/lib/server/password";
import { envSecrets, redactSecrets } from "../src/lib/server/secrets";

const here = dirname(fileURLToPath(import.meta.url));
config({ path: resolve(here, "../../.env"), quiet: true });

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index !== -1 ? process.argv[index + 1] : undefined;
}

function hasFlag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

function usage(): void {
  console.error(
    [
      "Usage:",
      "  npm run provision-user -- --username <name>              create or rotate a user",
      "  npm run provision-user -- --username <name> --admin      ... and grant admin",
      "  npm run provision-user -- --username <name> --promote    grant admin, no password",
      "  npm run provision-user -- --username <name> --demote     revoke admin, no password",
      "  npm run provision-user -- --username <name> --delete     delete a user",
      "",
      "The password is read from PROVISION_PASSWORD, or --password, or piped stdin.",
      "It is never printed. --promote and --demote change only the admin flag and",
      "need no password. Use --admin on the first account to bootstrap an admin.",
    ].join("\n"),
  );
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8").trim();
}

async function resolvePassword(): Promise<string | undefined> {
  const fromEnv = process.env.PROVISION_PASSWORD;
  if (fromEnv !== undefined && fromEnv !== "") {
    return fromEnv;
  }
  const flag = arg("password");
  if (flag !== undefined && flag !== "") {
    return flag;
  }
  if (!process.stdin.isTTY) {
    const piped = await readStdin();
    return piped.length > 0 ? piped : undefined;
  }
  return undefined;
}

async function main(): Promise<void> {
  const username = arg("username")?.trim();
  if (username === undefined || username === "") {
    usage();
    process.exit(1);
  }
  if (username.length > 200) {
    console.error("Username must be at most 200 characters, matching the login limit.");
    process.exit(1);
  }

  const env = parseEnv(process.env);
  const secrets = envSecrets(process.env);
  const users = createUserStore(env);
  await users.ensureSchema();

  if (hasFlag("delete")) {
    const removed = await users.deleteUser(username);
    console.log(redactSecrets(removed ? `deleted user: ${username}` : `no such user: ${username}`, secrets));
    return;
  }

  const promote = hasFlag("promote");
  const demote = hasFlag("demote");
  if (promote || demote) {
    if (promote && demote) {
      console.error("Choose one of --promote or --demote, not both.");
      process.exit(1);
    }
    const existing = await users.getUserByUsername(username);
    if (existing === null) {
      console.error(`No such user: ${username}. Create the user before changing admin access.`);
      process.exit(1);
    }
    await users.setAdmin(existing.id, promote);
    console.log(redactSecrets(`${promote ? "promoted" : "demoted"} user: ${username}`, secrets));
    return;
  }

  const password = await resolvePassword();
  if (password === undefined || password === "") {
    console.error("No password supplied. Set PROVISION_PASSWORD, pass --password, or pipe one on stdin.");
    process.exit(1);
  }
  if (!passwordWithinLimit(password)) {
    console.error(`Password is too long. Use at most ${MAX_PASSWORD_BYTES} bytes.`);
    process.exit(1);
  }

  const hash = await hashPassword(password);
  const user = await users.createUser(username, hash, hasFlag("admin"));
  console.log(redactSecrets(`provisioned user: ${username}${user.isAdmin ? " (admin)" : ""}`, secrets));
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "unknown error";
  console.error(`provisioning failed: ${redactSecrets(message, envSecrets(process.env))}`);
  process.exit(1);
});
