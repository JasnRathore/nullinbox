import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The session route behavior, with a fake Hono app. The fake mirrors the
 * documented route contract in docs/SERVER.md: a good login returns a token
 * and domain, and `/auth/me` accepts only the good bearer token.
 */
vi.mock("@nullinbox/server", () => {
  const fakeFetch = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);

    if (url.pathname === "/auth/login" && request.method === "POST") {
      const body = (await request.json()) as { username?: string; password?: string };
      if (body.username === "alice" && body.password === "hunter2") {
        return Response.json({
          token: "good-token",
          expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
          domain: "nullinbox.fun",
          isAdmin: true,
        });
      }
      return Response.json(
        { error: { code: "unauthorized", message: "Invalid username or password" } },
        { status: 401 },
      );
    }

    if (url.pathname === "/auth/me") {
      const authorization = request.headers.get("authorization");
      if (authorization === "Bearer good-token") {
        return Response.json({ id: 1, username: "alice", isAdmin: true });
      }
      return Response.json(
        { error: { code: "unauthorized", message: "Authentication required" } },
        { status: 401 },
      );
    }

    return Response.json(
      { error: { code: "not_found", message: "Not found" } },
      { status: 404 },
    );
  };

  return {
    createDeps: () => ({ env: { domain: "nullinbox.fun" } }),
    createApp: () => ({ fetch: fakeFetch }),
  };
});

const { POST, GET, DELETE } = await import("../app/api/session/route");

function loginRequest(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/session", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("web session bridge", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("logs in, sets an httpOnly cookie, and never returns the token", async () => {
    const response = await POST(loginRequest({ username: "alice", password: "hunter2" }));

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toEqual({
      authenticated: true,
      domain: "nullinbox.fun",
      isAdmin: true,
    });
    expect(JSON.stringify(body)).not.toContain("good-token");

    const cookie = response.headers.get("set-cookie") ?? "";
    expect(cookie).toContain("ni_session=good-token");
    expect(cookie.toLowerCase()).toContain("httponly");
    expect(cookie.toLowerCase()).toContain("samesite=lax");
    expect(cookie.toLowerCase()).toContain("path=/");
  });

  it("forwards a rejected login and does not set a cookie", async () => {
    const response = await POST(loginRequest({ username: "alice", password: "wrong" }));

    expect(response.status).toBe(401);
    expect(response.headers.get("set-cookie")).toBeNull();
    const body = await response.json();
    expect(body.error.code).toBe("unauthorized");
  });

  it("reports the signed-in user from the cookie", async () => {
    const request = new NextRequest("http://localhost/api/session", {
      headers: { cookie: "ni_session=good-token" },
    });

    const response = await GET(request);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      authenticated: true,
      domain: "nullinbox.fun",
      isAdmin: true,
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

  it("clears an expired cookie and reports logged out", async () => {
    const request = new NextRequest("http://localhost/api/session", {
      headers: { cookie: "ni_session=expired-token" },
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