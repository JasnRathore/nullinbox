import { describe, expect, it } from "vitest";
import { UpstreamError } from "../../src/lib/server/errors";
import { appWith, seededDeps, TEST_ENV, tokenFor } from "./helpers";
import type { Seeded } from "./helpers";

const PAGE = {
  object: "list",
  has_more: true,
  data: [
    { id: "e_1", from: "a@b.com", to: ["jazz-hornet-42@example.com"], subject: "Hi" },
  ],
};

async function authed(seed: Seeded, path: string): Promise<Response> {
  const token = await tokenFor(seed.deps);
  return appWith(seed.deps).request(path, { headers: { authorization: `Bearer ${token}` } });
}

async function authedSend(seed: Seeded, body: unknown): Promise<Response> {
  const token = await tokenFor(seed.deps);
  return appWith(seed.deps).request("/mail/send", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
}

describe("GET /mail/receiving", () => {
  it("requires authentication", async () => {
    const seed = await seededDeps();
    expect((await appWith(seed.deps).request("/mail/receiving")).status).toBe(401);
  });

  it("passes pagination through and returns the domain-wide page", async () => {
    const seed = await seededDeps();
    seed.resend.listResponse = PAGE;
    const response = await authed(seed, "/mail/receiving?limit=25&after=e_9");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(PAGE);
    const call = seed.resend.calls.find((c) => c.type === "list");
    expect(call).toEqual({ type: "list", params: { limit: 25, after: "e_9" } });
  });

  it("clamps an out-of-range limit", async () => {
    const seed = await seededDeps();
    await authed(seed, "/mail/receiving?limit=9999");
    const call = seed.resend.calls.find((c) => c.type === "list");
    expect(call).toEqual({ type: "list", params: { limit: 100, after: undefined } });
  });
});

describe("GET /mail/receiving/:id", () => {
  it("returns one message through the proxy", async () => {
    const seed = await seededDeps();
    seed.resend.getResponse = { id: "e_7", subject: "detail", text: "body" };
    const response = await authed(seed, "/mail/receiving/e_7");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ id: "e_7", subject: "detail", text: "body" });
    expect(seed.resend.calls).toContainEqual({ type: "get", id: "e_7" });
  });
});

describe("POST /mail/send", () => {
  it("sends an authenticated message and returns the receipt", async () => {
    const seed = await seededDeps();
    seed.resend.sendResponse = { id: "e_sent_1" };
    const response = await authedSend(seed, {
      from: "jazz-hornet-42@example.com",
      to: ["someone@else.com"],
      subject: "Hello",
      html: "<p>Hi</p>",
      text: "Hi",
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ id: "e_sent_1" });
    expect(seed.resend.calls).toContainEqual({
      type: "send",
      input: {
        from: "jazz-hornet-42@example.com",
        to: ["someone@else.com"],
        subject: "Hello",
        html: "<p>Hi</p>",
        text: "Hi",
      },
    });
  });

  it("rejects an off-domain from before calling Resend", async () => {
    const seed = await seededDeps();
    const response = await authedSend(seed, {
      from: "someone@other-domain.com",
      to: "a@b.com",
      subject: "No",
      html: "<p>No</p>",
    });
    expect(response.status).toBe(400);
    const text = await response.text();
    const body = JSON.parse(text) as { error: { code: string; message: string } };
    expect(body.error.code).toBe("invalid_request");
    expect(text).not.toContain(TEST_ENV.resendKey);
    expect(seed.resend.calls).toHaveLength(0);
  });

  it("rejects a malformed body before calling Resend", async () => {
    const seed = await seededDeps();
    const response = await authedSend(seed, {
      from: "jazz-hornet-42@example.com",
      to: "a@b.com",
      subject: "Missing html",
    });
    expect(response.status).toBe(400);
    expect(seed.resend.calls).toHaveLength(0);
  });

  it("requires authentication", async () => {
    const seed = await seededDeps();
    const response = await appWith(seed.deps).request("/mail/send", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ from: "a@example.com", to: "b@c.com", subject: "s", html: "<p>x</p>" }),
    });
    expect(response.status).toBe(401);
  });

  it("rejects html above the size limit before calling Resend", async () => {
    const seed = await seededDeps();
    const response = await authedSend(seed, {
      from: "jazz-hornet-42@example.com",
      to: "a@b.com",
      subject: "huge",
      html: "a".repeat(1_000_001),
    });
    expect(response.status).toBe(400);
    expect(seed.resend.calls).toHaveLength(0);
  });

  it("rejects a subject containing control characters", async () => {
    const seed = await seededDeps();
    const response = await authedSend(seed, {
      from: "jazz-hornet-42@example.com",
      to: "a@b.com",
      subject: "hello\r\nBcc: attacker@example.com",
      html: "<p>x</p>",
    });
    expect(response.status).toBe(400);
    expect(seed.resend.calls).toHaveLength(0);
  });
});

describe("upstream failure mapping", () => {
  it.each([
    [429, 429, "rate_limited"],
    [500, 502, "upstream_error"],
    [503, 502, "upstream_error"],
    [0, 503, "upstream_unavailable"],
    [403, 502, "upstream_error"],
  ])("maps Resend status %i to %i %s", async (upstream, expectedStatus, expectedCode) => {
    const seed = await seededDeps();
    seed.resend.error = new UpstreamError(upstream, { message: "upstream detail" });
    const response = await authed(seed, "/mail/receiving");
    expect(response.status).toBe(expectedStatus);
    const body = (await response.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe(expectedCode);
    expect(JSON.stringify(body)).not.toContain(TEST_ENV.resendKey);
  });

  it("surfaces a short validation message from Resend", async () => {
    const seed = await seededDeps();
    seed.resend.error = new UpstreamError(422, { message: "The domain is not verified" });
    const response = await authedSend(seed, {
      from: "jazz-hornet-42@example.com",
      to: "a@b.com",
      subject: "s",
      html: "<p>x</p>",
    });
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error: { code: string; message: string } };
    expect(body.error).toEqual({ code: "invalid_request", message: "The domain is not verified" });
  });
});

describe("secret containment", () => {
  it("drops an upstream error message that carries a server secret", async () => {
    const seed = await seededDeps();
    seed.resend.error = new UpstreamError(400, {
      message: `bad request with ${TEST_ENV.resendKey}`,
    });
    const response = await authed(seed, "/mail/receiving");
    expect(response.status).toBe(400);
    const text = await response.text();
    expect(text).not.toContain(TEST_ENV.resendKey);
    const body = JSON.parse(text) as { error: { message: string } };
    expect(body.error.message).toBe("The mail provider rejected the request");
  });

  it("rejects a proxied payload that carries a server secret", async () => {
    const seed = await seededDeps();
    seed.resend.listResponse = { data: [{ note: TEST_ENV.sessionSecret }] };
    const response = await authed(seed, "/mail/receiving");
    expect(response.status).toBe(502);
    const text = await response.text();
    expect(text).not.toContain(TEST_ENV.sessionSecret);
  });
});
