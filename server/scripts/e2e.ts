import { randomBytes } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve, type ServerType } from "@hono/node-server";
import { config } from "dotenv";
import { createApp } from "../src/create-app.js";
import { createDeps } from "../src/deps.js";
import { hashPassword } from "../src/password.js";
import { envSecrets, redactSecrets } from "../src/secrets.js";
import type { Deps } from "../src/types.js";

// Local end-to-end check. It boots the real Hono server, provisions a throwaway
// user in the real Turso database, and drives login, receiving, and sending over
// HTTP with the real Resend key. It prints check names and outcomes only and
// NEVER prints an environment value, token, or password.

const here = dirname(fileURLToPath(import.meta.url));
config({ path: resolve(here, "../../.env"), quiet: true });

const SECRETS = envSecrets(process.env);

interface CheckResult {
  name: string;
  passed: boolean;
  detail: string;
}

const results: CheckResult[] = [];

function assert(condition: unknown, detail: string): asserts condition {
  if (!condition) {
    throw new Error(detail);
  }
}

function assertNoSecrets(text: string): void {
  for (const secret of SECRETS) {
    if (text.includes(secret)) {
      throw new Error("response contained an environment value");
    }
  }
}

async function check(name: string, run: () => Promise<string>): Promise<void> {
  try {
    const detail = await run();
    results.push({ name, passed: true, detail });
    console.log(`PASS  ${name}${detail ? ` (${detail})` : ""}`);
  } catch (error) {
    const detail = redactSecrets(
      error instanceof Error ? error.message : "unknown error",
      SECRETS,
    );
    results.push({ name, passed: false, detail });
    console.log(`FAIL  ${name} (${detail})`);
  }
}

async function main(): Promise<void> {
  const deps: Deps = createDeps(process.env);
  const domain = deps.env.domain;
  const username = `e2e-${randomBytes(6).toString("hex")}`;
  const password = randomBytes(18).toString("base64url");

  await deps.users.ensureSchema();
  await deps.users.createUser(username, await hashPassword(password), false);
  console.log(`provisioned throwaway user ${username} in Turso`);

  const app = createApp(() => deps);
  const server: ServerType = serve({ fetch: app.fetch, port: 0 });
  const port = await new Promise<number>((resolvePort) => {
    server.once("listening", () => {
      const address = server.address();
      resolvePort(typeof address === "object" && address !== null ? address.port : 0);
    });
  });
  const base = `http://127.0.0.1:${port}`;
  console.log(`server listening on ${base}`);

  let token = "";

  try {
    await check("health reports Turso reachable", async () => {
      const response = await fetch(`${base}/health`);
      const text = await response.text();
      assertNoSecrets(text);
      assert(response.status === 200, `expected 200, got ${response.status}`);
      const body = JSON.parse(text) as { status?: string; turso?: string };
      assert(body.status === "ok" && body.turso === "ok", "health body was not ok");
      return "200 ok";
    });

    await check("login rejects a wrong password", async () => {
      const response = await fetch(`${base}/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username, password: "wrong-password" }),
      });
      const text = await response.text();
      assertNoSecrets(text);
      assert(response.status === 401, `expected 401, got ${response.status}`);
      return "401";
    });

    await check("login returns an expiring signed token and the domain", async () => {
      const response = await fetch(`${base}/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username, password }),
      });
      const text = await response.text();
      assertNoSecrets(text);
      assert(response.status === 200, `expected 200, got ${response.status}`);
      const body = JSON.parse(text) as { token?: string; expiresAt?: string; domain?: string };
      assert(typeof body.token === "string" && body.token.split(".").length === 3, "token was not a three-part JWT");
      assert(typeof body.expiresAt === "string" && body.expiresAt.length > 0, "expiresAt missing");
      assert(body.domain === domain, "domain did not match");
      assert(!body.token.includes(password), "token embedded the password");
      token = body.token;
      return "200 token issued";
    });

    await check("receiving rejects a missing token", async () => {
      const response = await fetch(`${base}/mail/receiving`);
      const text = await response.text();
      assertNoSecrets(text);
      assert(response.status === 401, `expected 401, got ${response.status}`);
      return "401";
    });

    await check("receiving returns a paginated page for an authenticated user", async () => {
      const response = await fetch(`${base}/mail/receiving?limit=5`, {
        headers: { authorization: `Bearer ${token}` },
      });
      const text = await response.text();
      assertNoSecrets(text);
      assert(response.status === 200, `expected 200, got ${response.status}`);
      const body = JSON.parse(text) as { data?: unknown; has_more?: unknown };
      assert(Array.isArray(body.data), "response had no data array");
      return "200 data[]";
    });

    await check("sending rejects an off-domain from before Resend", async () => {
      const response = await fetch(`${base}/mail/send`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({
          from: "nobody@off-domain.invalid",
          to: `nullinbox-e2e@${domain}`,
          subject: "rejected",
          html: "<p>rejected</p>",
        }),
      });
      const text = await response.text();
      assertNoSecrets(text);
      assert(response.status === 400, `expected 400, got ${response.status}`);
      return "400";
    });

    const to = process.env.E2E_TO ?? `nullinbox-e2e@${domain}`;
    await check("sending returns a Resend receipt for an authenticated user", async () => {
      const response = await fetch(`${base}/mail/send`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({
          from: `nullinbox-e2e@${domain}`,
          to,
          subject: "nullinbox e2e",
          html: "<p>nullinbox end-to-end check</p>",
          text: "nullinbox end-to-end check",
        }),
      });
      const text = await response.text();
      assertNoSecrets(text);
      assert(response.status === 200, `expected 200, got ${response.status}: ${text.slice(0, 120)}`);
      const body = JSON.parse(text) as { id?: string };
      assert(typeof body.id === "string" && body.id.length > 0, "no receipt id");
      return "200 receipt (consumed 1 Resend email)";
    });

    await check("deleting the user blocks the next request", async () => {
      await deps.users.deleteUser(username);
      const response = await fetch(`${base}/mail/receiving`, {
        headers: { authorization: `Bearer ${token}` },
      });
      const text = await response.text();
      assertNoSecrets(text);
      assert(response.status === 401, `expected 401, got ${response.status}`);
      return "401 after delete";
    });
  } finally {
    await deps.users.deleteUser(username).catch(() => false);
    await new Promise<void>((resolveClose, reject) => {
      server.close((error) => (error ? reject(error) : resolveClose()));
    });
  }

  const failed = results.filter((result) => !result.passed);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length > 0) {
    process.exit(1);
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "unknown error";
  console.error(`e2e aborted: ${redactSecrets(message, SECRETS)}`);
  process.exit(1);
});
