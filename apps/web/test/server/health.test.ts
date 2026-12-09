import { describe, expect, it } from "vitest";

import { createDeps } from "../../src/lib/server/deps";
import { errorResponse } from "../../src/lib/server/http";
import { appWith, makeDeps, FakeUserStore } from "./helpers";

describe("GET /health", () => {
  it("reports ok when Turso is reachable", async () => {
    const response = await appWith(makeDeps()).request("/health");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "ok", turso: "ok" });
  });

  it("reports unavailable without leaking the database error", async () => {
    const users = new FakeUserStore();
    users.pingError = new Error("connection refused for libsql://secret-host.turso.io");
    const response = await appWith(makeDeps({ users })).request("/health");
    expect(response.status).toBe(503);
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({ status: "error", turso: "unavailable" });
    expect(text).not.toContain("secret-host");
  });

  it("returns a safe config_error when the environment is incomplete", async () => {
    let caught: unknown;
    try {
      createDeps({ RESEND_KEY: "re_leak_me" });
    } catch (error) {
      caught = error;
    }
    const response = errorResponse(caught, undefined);
    expect(response.status).toBe(500);
    const text = await response.text();
    const body = JSON.parse(text) as { error: { code: string; message: string } };
    expect(body.error.code).toBe("config_error");
    expect(body.error.message).toContain("SESSION_SECRET");
    expect(text).not.toContain("re_leak_me");
  });
});
