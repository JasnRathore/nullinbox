import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { signSession } from "../src/lib/server/token";
import {
  FakeResendClient,
  FakeUserStore,
  makeDeps,
  TEST_ENV,
  TEST_PASSWORD,
  testPasswordHash,
} from "./server/helpers";

/**
 * The session route uses the real login and me handlers with fake dependencies.
 * Only `getDeps` is mocked, which is where the route reads the environment.
 */
const state = vi.hoisted(() => ({ deps: undefined as unknown }));
vi.mock("@/lib/server/runtime", () => ({ getDeps: () => state.deps }));

const { POST, GET, DELETE } = await import("../app/api/session/route");

const ENV = { ...TEST_ENV, domain: "nullinbox.fun" };

async function buildDeps() {
  const users = new FakeUserStore();
  users.seed("alice", await testPasswordHash(), true);
  return makeDeps({ users, resend: new FakeResendClient(), env: ENV });
}

function loginRequest(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/session", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("web session bridge", () => {
  beforeEach(async () => {
    state.deps = await buildDeps();
  });

  it("logs in, sets an httpOnly cookie, and never returns the token", async () => {
    const response = await POST(loginRequest({ username: "alice", password: TEST_PASSWORD }));

    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toEqual({
      authenticated: true,
      domain: "nullinbox.fun",
      isAdmin: true,
      username: "alice",
    });
    expect(body.token).toBeUndefined();

    const cookie = response.headers.get("set-cookie") ?? "";
    expect(cookie).toContain("ni_session=");
    expect(cookie.toLowerCase()).toContain("httponly");
    expect(cookie.toLowerCase()).toContain("samesite=lax");
    expect(cookie.toLowerCase()).toContain("path=/");
  });

  it("forwards a rejected login and does not set a cookie", async () => {
    const response = await POST(loginRequest({ username: "alice", password: "wrong" }));

    expect(response.status).toBe(401);
    expect(response.headers.get("set-cookie")).toBeNull();
    const body = (await response.json()) as { error: { code: string } };
    expect(body.error.code).toBe("unauthorized");
  });

  it("reports the signed-in user from the cookie", async () => {
    const deps = state.deps as ReturnType<typeof makeDeps>;
    const { token } = await signSession(deps.env, 1);
    const request = new NextRequest("http://localhost/api/session", {
      headers: { cookie: `ni_session=${token}` },
    });

    const response = await GET(request);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      authenticated: true,
      domain: "nullinbox.fun",
      isAdmin: true,
      username: "alice",
    });
  });

  it("reports logged out when no cookie is present", async () => {
    const request = new NextRequest("http://localhost/api/session");

    const response = await GET(request);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      authenticated: false,
      domain: null,
      isAdmin: false,
    });
  });

  it("clears an invalid cookie and reports logged out", async () => {
    const request = new NextRequest("http://localhost/api/session", {
      headers: { cookie: "ni_session=not-a-valid-token" },
    });

    const response = await GET(request);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      authenticated: false,
      domain: null,
      isAdmin: false,
    });
    expect(response.headers.get("set-cookie") ?? "").toContain("ni_session=");
  });

  it("logs out by clearing the cookie", async () => {
    const response = await DELETE();

    expect(response.status).toBe(204);
    const cookie = response.headers.get("set-cookie") ?? "";
    expect(cookie).toContain("ni_session=");
    expect(cookie.toLowerCase()).toContain("max-age=0");
  });
});