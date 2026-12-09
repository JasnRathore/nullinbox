import { describe, expect, it } from "vitest";
import { hashPassword } from "../../src/lib/server/password";
import { appWith, login, seededDeps, tokenFor } from "./helpers";
import type { Seeded } from "./helpers";

const CREATED_AT = "2026-01-01T00:00:00.000Z";

/** Seed `alice` and grant her admin. Alice is always id 1. */
async function adminDeps(): Promise<Seeded> {
  const seed = await seededDeps();
  await seed.users.setAdmin(1, true);
  return seed;
}

function bearer(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

function jsonBody(body: unknown): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  };
}

describe("GET /auth/me", () => {
  it("returns the id, username, and admin flag of the caller", async () => {
    const seed = await adminDeps();
    const token = await tokenFor(seed.deps);
    const response = await appWith(seed.deps).request("/auth/me", {
      headers: bearer(token),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ id: 1, username: "alice", isAdmin: true });
  });

  it("reports isAdmin false for a normal user", async () => {
    const seed = await seededDeps();
    const token = await tokenFor(seed.deps);
    const response = await appWith(seed.deps).request("/auth/me", {
      headers: bearer(token),
    });
    expect(await response.json()).toEqual({ id: 1, username: "alice", isAdmin: false });
  });

  it("requires authentication", async () => {
    const seed = await seededDeps();
    expect((await appWith(seed.deps).request("/auth/me")).status).toBe(401);
  });
});

describe("POST /auth/login isAdmin", () => {
  it("includes isAdmin false for a normal user", async () => {
    const seed = await seededDeps();
    const body = (await (await login(seed.deps)).json()) as { isAdmin: boolean };
    expect(body.isAdmin).toBe(false);
  });

  it("includes isAdmin true for an admin", async () => {
    const seed = await adminDeps();
    const body = (await (await login(seed.deps)).json()) as { isAdmin: boolean };
    expect(body.isAdmin).toBe(true);
  });
});

describe("admin authorization", () => {
  it("rejects an unauthenticated request", async () => {
    const response = await appWith((await adminDeps()).deps).request("/admin/users");
    expect(response.status).toBe(401);
  });

  it("rejects a non-admin with 403 forbidden", async () => {
    const seed = await seededDeps();
    const token = await tokenFor(seed.deps);
    const response = await appWith(seed.deps).request("/admin/users", {
      headers: bearer(token),
    });
    expect(response.status).toBe(403);
    const body = (await response.json()) as { error: { code: string } };
    expect(body.error.code).toBe("forbidden");
  });

  it("reads admin status from the store, not the token", async () => {
    const seed = await adminDeps();
    const token = await tokenFor(seed.deps);
    // Revoking admin takes effect on the next request, even with the same token.
    await seed.users.setAdmin(1, false);
    const response = await appWith(seed.deps).request("/admin/users", {
      headers: bearer(token),
    });
    expect(response.status).toBe(403);
  });
});

describe("GET /admin/users", () => {
  it("lists users without any password material", async () => {
    const seed = await adminDeps();
    await seed.users.createUser("bob", "hash-bob", false);
    const token = await tokenFor(seed.deps);
    const response = await appWith(seed.deps).request("/admin/users", {
      headers: bearer(token),
    });
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toContain("hash-bob");
    expect(text.toLowerCase()).not.toContain("password");
    const body = JSON.parse(text) as { users: unknown[] };
    expect(body.users).toEqual([
      { id: 1, username: "alice", isAdmin: true, createdAt: CREATED_AT },
      { id: 2, username: "bob", isAdmin: false, createdAt: CREATED_AT },
    ]);
  });
});

describe("POST /admin/users", () => {
  it("creates a normal user and lets them log in", async () => {
    const seed = await adminDeps();
    const token = await tokenFor(seed.deps);
    const response = await appWith(seed.deps).request("/admin/users", {
      ...jsonBody({ username: "bob", password: "bob-password" }),
      headers: { "content-type": "application/json", ...bearer(token) },
    });
    expect(response.status).toBe(201);
    const body = (await response.json()) as {
      id: number;
      username: string;
      isAdmin: boolean;
      createdAt: string;
    };
    expect(body).toEqual({ id: 2, username: "bob", isAdmin: false, createdAt: CREATED_AT });
    expect((await login(seed.deps, "bob", "bob-password")).status).toBe(200);
  });

  it("creates an admin when isAdmin is true", async () => {
    const seed = await adminDeps();
    const token = await tokenFor(seed.deps);
    const response = await appWith(seed.deps).request("/admin/users", {
      ...jsonBody({ username: "bob", password: "bob-password", isAdmin: true }),
      headers: { "content-type": "application/json", ...bearer(token) },
    });
    expect(response.status).toBe(201);
    const body = (await response.json()) as { isAdmin: boolean };
    expect(body.isAdmin).toBe(true);
  });

  it("rejects a duplicate username with 409 username_taken", async () => {
    const seed = await adminDeps();
    const token = await tokenFor(seed.deps);
    const response = await appWith(seed.deps).request("/admin/users", {
      ...jsonBody({ username: "Alice", password: "whatever" }),
      headers: { "content-type": "application/json", ...bearer(token) },
    });
    expect(response.status).toBe(409);
    const body = (await response.json()) as { error: { code: string } };
    expect(body.error.code).toBe("username_taken");
  });

  it("rejects a missing password and an over-long password with 400", async () => {
    const seed = await adminDeps();
    const token = await tokenFor(seed.deps);
    const headers = { "content-type": "application/json", ...bearer(token) };
    const missing = await appWith(seed.deps).request("/admin/users", {
      method: "POST",
      headers,
      body: JSON.stringify({ username: "bob" }),
    });
    expect(missing.status).toBe(400);
    const tooLong = await appWith(seed.deps).request("/admin/users", {
      method: "POST",
      headers,
      body: JSON.stringify({ username: "bob", password: "a".repeat(73) }),
    });
    expect(tooLong.status).toBe(400);
  });

  it("rejects an over-long username with 400", async () => {
    const seed = await adminDeps();
    const token = await tokenFor(seed.deps);
    const response = await appWith(seed.deps).request("/admin/users", {
      ...jsonBody({ username: "a".repeat(201), password: "password" }),
      headers: { "content-type": "application/json", ...bearer(token) },
    });
    expect(response.status).toBe(400);
  });

  it("rejects a non-admin", async () => {
    const seed = await seededDeps();
    const token = await tokenFor(seed.deps);
    const response = await appWith(seed.deps).request("/admin/users", {
      ...jsonBody({ username: "bob", password: "password" }),
      headers: { "content-type": "application/json", ...bearer(token) },
    });
    expect(response.status).toBe(403);
  });
});

describe("PATCH /admin/users/:id", () => {
  async function patch(
    seed: Seeded,
    id: number,
    body: unknown,
  ): Promise<Response> {
    const token = await tokenFor(seed.deps);
    return appWith(seed.deps).request(`/admin/users/${id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", ...bearer(token) },
      body: JSON.stringify(body),
    });
  }

  it("grants and revokes admin", async () => {
    const seed = await adminDeps();
    const bob = await seed.users.createUser("bob", "hash", false);
    const granted = await patch(seed, bob.id, { isAdmin: true });
    expect(granted.status).toBe(200);
    expect((await granted.json()) as unknown).toEqual({
      id: bob.id,
      username: "bob",
      isAdmin: true,
      createdAt: CREATED_AT,
    });
    const revoked = await patch(seed, bob.id, { isAdmin: false });
    expect(revoked.status).toBe(200);
    expect(((await revoked.json()) as { isAdmin: boolean }).isAdmin).toBe(false);
  });

  it("returns 404 user_not_found for an unknown id", async () => {
    const seed = await adminDeps();
    const response = await patch(seed, 999, { isAdmin: true });
    expect(response.status).toBe(404);
    const body = (await response.json()) as { error: { code: string } };
    expect(body.error.code).toBe("user_not_found");
  });

  it("returns 400 cannot_demote_self", async () => {
    const seed = await adminDeps();
    const response = await patch(seed, 1, { isAdmin: false });
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error: { code: string } };
    expect(body.error.code).toBe("cannot_demote_self");
  });

  it("allows an admin to keep their own admin flag set", async () => {
    const seed = await adminDeps();
    const response = await patch(seed, 1, { isAdmin: true });
    expect(response.status).toBe(200);
  });

  it("rejects a non-boolean isAdmin with 400", async () => {
    const seed = await adminDeps();
    const bob = await seed.users.createUser("bob", "hash", false);
    const response = await patch(seed, bob.id, { isAdmin: "yes" });
    expect(response.status).toBe(400);
  });

  it("rejects a malformed id with 400", async () => {
    const seed = await adminDeps();
    const token = await tokenFor(seed.deps);
    const response = await appWith(seed.deps).request("/admin/users/abc", {
      method: "PATCH",
      headers: { "content-type": "application/json", ...bearer(token) },
      body: JSON.stringify({ isAdmin: true }),
    });
    expect(response.status).toBe(400);
  });
});

describe("POST /admin/users/:id/password", () => {
  it("resets a password and invalidates the old one", async () => {
    const seed = await adminDeps();
    const bob = await seed.users.createUser(
      "bob",
      await hashPassword("old-password"),
      false,
    );
    const token = await tokenFor(seed.deps);
    const response = await appWith(seed.deps).request(
      `/admin/users/${bob.id}/password`,
      {
        method: "POST",
        headers: { "content-type": "application/json", ...bearer(token) },
        body: JSON.stringify({ password: "new-password" }),
      },
    );
    expect(response.status).toBe(204);
    expect((await login(seed.deps, "bob", "new-password")).status).toBe(200);
    expect((await login(seed.deps, "bob", "old-password")).status).toBe(401);
  });

  it("returns 404 for an unknown id and 400 for a bad body", async () => {
    const seed = await adminDeps();
    const token = await tokenFor(seed.deps);
    const missing = await appWith(seed.deps).request("/admin/users/999/password", {
      method: "POST",
      headers: { "content-type": "application/json", ...bearer(token) },
      body: JSON.stringify({ password: "new-password" }),
    });
    expect(missing.status).toBe(404);
    const bad = await appWith(seed.deps).request("/admin/users/1/password", {
      method: "POST",
      headers: { "content-type": "application/json", ...bearer(token) },
      body: JSON.stringify({ password: "a".repeat(73) }),
    });
    expect(bad.status).toBe(400);
  });
});

describe("DELETE /admin/users/:id", () => {
  it("deletes another user and blocks their next request", async () => {
    const seed = await adminDeps();
    const bob = await seed.users.createUser(
      "bob",
      await hashPassword("bob-password"),
      false,
    );
    const adminToken = await tokenFor(seed.deps);
    const bobToken = await tokenForBob(seed);

    const response = await appWith(seed.deps).request(`/admin/users/${bob.id}`, {
      method: "DELETE",
      headers: bearer(adminToken),
    });
    expect(response.status).toBe(204);
    expect(await seed.users.getUserById(bob.id)).toBeNull();

    const after = await appWith(seed.deps).request("/auth/me", {
      headers: bearer(bobToken),
    });
    expect(after.status).toBe(401);
  });

  it("returns 400 cannot_delete_self", async () => {
    const seed = await adminDeps();
    const token = await tokenFor(seed.deps);
    const response = await appWith(seed.deps).request("/admin/users/1", {
      method: "DELETE",
      headers: bearer(token),
    });
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error: { code: string } };
    expect(body.error.code).toBe("cannot_delete_self");
  });

  it("returns 404 user_not_found for an unknown id", async () => {
    const seed = await adminDeps();
    const token = await tokenFor(seed.deps);
    const response = await appWith(seed.deps).request("/admin/users/999", {
      method: "DELETE",
      headers: bearer(token),
    });
    expect(response.status).toBe(404);
  });
});

/** A token for the second user, `bob`, without disturbing admin `alice`. */
async function tokenForBob(seed: Seeded): Promise<string> {
  const response = await login(seed.deps, "bob", "bob-password");
  const body = (await response.json()) as { token: string };
  return body.token;
}
