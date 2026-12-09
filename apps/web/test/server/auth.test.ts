import { describe, expect, it } from "vitest";
import { hashPassword } from "../../src/lib/server/password";
import { signSession } from "../../src/lib/server/token";
import {
  appWith,
  login,
  seededDeps,
  TEST_ENV,
  TEST_PASSWORD,
  tokenFor,
} from "./helpers";

describe("POST /auth/login", () => {
  it("returns an expiring signed token and the mail domain", async () => {
    const { deps } = await seededDeps();
    const response = await login(deps);
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      token: string;
      expiresAt: string;
      domain: string;
    };
    expect(body.token.split(".")).toHaveLength(3);
    expect(body.token).not.toContain(TEST_PASSWORD);
    expect(body.domain).toBe(TEST_ENV.domain);
    expect(new Date(body.expiresAt).getTime()).toBeGreaterThan(Date.now());
  });

  it("returns the same generic failure for a wrong password and an unknown user", async () => {
    const { deps } = await seededDeps();
    const wrongPassword = await login(deps, "alice", "not-the-password");
    const unknownUser = await login(deps, "nobody", TEST_PASSWORD);
    expect(wrongPassword.status).toBe(401);
    expect(unknownUser.status).toBe(401);
    const wrongBody = (await wrongPassword.json()) as { error: { code: string; message: string } };
    const unknownBody = (await unknownUser.json()) as { error: { code: string; message: string } };
    expect(wrongBody).toEqual(unknownBody);
    expect(wrongBody.error.message).toBe("Invalid username or password");
  });

  it("rejects a malformed body", async () => {
    const { deps } = await seededDeps();
    const response = await appWith(deps).request("/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "alice" }),
    });
    expect(response.status).toBe(400);
  });

  it("rejects a password longer than bcrypt's 72-byte limit", async () => {
    const { deps } = await seededDeps();
    const response = await login(deps, "alice", "a".repeat(73));
    expect(response.status).toBe(400);
  });

  it("rejects a body above the size limit", async () => {
    const { deps } = await seededDeps();
    const response = await appWith(deps).request("/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "alice", password: "a".repeat(2 * 1024 * 1024) }),
    });
    expect(response.status).toBe(413);
  });

  it("rejects an oversized streamed body with no usable Content-Length", async () => {
    const { deps } = await seededDeps();
    const chunk = new TextEncoder().encode("a".repeat(1_000_000));
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(chunk);
        controller.enqueue(chunk);
        controller.enqueue(chunk);
        controller.close();
      },
    });
    const response = await appWith(deps).request("/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: stream,
      duplex: "half",
    } as unknown as RequestInit);
    expect(response.status).toBe(413);
  });

  it("throttles repeated failures and clears on success", async () => {
    const { deps } = await seededDeps();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await login(deps, "alice", "wrong");
      expect(response.status).toBe(401);
    }
    const blocked = await login(deps, "alice", TEST_PASSWORD);
    expect(blocked.status).toBe(429);
    const blockedBody = (await blocked.json()) as { error: { code: string } };
    expect(blockedBody.error.code).toBe("too_many_attempts");

    // A different username from a different address has its own buckets.
    const otherUser = await appWith(deps).request("/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json", "x-real-ip": "203.0.113.7" },
      body: JSON.stringify({ username: "bob", password: "wrong" }),
    });
    expect(otherUser.status).toBe(401);
  });

  it("throttles a username across different client addresses", async () => {
    const { deps } = await seededDeps();
    const app = appWith(deps);
    for (let i = 0; i < 5; i += 1) {
      const response = await app.request("/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json", "x-real-ip": `10.0.0.${i}` },
        body: JSON.stringify({ username: "alice", password: "wrong" }),
      });
      expect(response.status).toBe(401);
    }
    const blocked = await app.request("/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json", "x-real-ip": "10.0.0.99" },
      body: JSON.stringify({ username: "alice", password: "wrong" }),
    });
    expect(blocked.status).toBe(429);
  });

  it("does not let concurrent attempts slip past the throttle", async () => {
    const { deps } = await seededDeps();
    const app = appWith(deps);
    const attempts = await Promise.all(
      Array.from({ length: 10 }, () =>
        app.request("/auth/login", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ username: "alice", password: "wrong" }),
        }),
      ),
    );
    const statuses = attempts.map((response) => response.status);
    expect(statuses.filter((status) => status === 401)).toHaveLength(5);
    expect(statuses.filter((status) => status === 429)).toHaveLength(5);
  });
});

describe("authentication middleware on /mail/*", () => {
  it("rejects a missing or malformed Authorization header", async () => {
    const { deps } = await seededDeps();
    const app = appWith(deps);
    expect((await app.request("/mail/receiving")).status).toBe(401);
    expect(
      (await app.request("/mail/receiving", { headers: { authorization: "Token abc" } })).status,
    ).toBe(401);
  });

  it("accepts a valid token", async () => {
    const { deps } = await seededDeps();
    const token = await tokenFor(deps);
    const response = await appWith(deps).request("/mail/receiving", {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.status).toBe(200);
  });

  it("rejects an expired token", async () => {
    const { deps } = await seededDeps();
    const { token } = await signSession(TEST_ENV, 1, Math.floor(Date.now() / 1000) - 7200);
    const response = await appWith(deps).request("/mail/receiving", {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.status).toBe(401);
  });

  it("rejects a token with an invalid signature", async () => {
    const { deps } = await seededDeps();
    const { token } = await signSession(
      { ...TEST_ENV, sessionSecret: "a-completely-different-secret-value-32-chars" },
      1,
    );
    const response = await appWith(deps).request("/mail/receiving", {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.status).toBe(401);
  });

  it("rejects the next request after the user is deleted", async () => {
    const { deps, users } = await seededDeps();
    const token = await tokenFor(deps);
    await users.deleteUser("alice");
    const response = await appWith(deps).request("/mail/receiving", {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.status).toBe(401);
  });

  it("keeps a token valid across a password change until it expires", async () => {
    const { deps, users } = await seededDeps();
    const token = await tokenFor(deps);
    await users.createUser("alice", await hashPassword("a-brand-new-password"), false);
    const response = await appWith(deps).request("/mail/receiving", {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.status).toBe(200);
  });
});
