import { describe, expect, it, vi } from "vitest";
import { UpstreamError } from "../../src/lib/server/errors";
import { createResendClient } from "../../src/lib/server/resend";
import { TEST_ENV } from "./helpers";

const BASE = "https://mock.resend.test";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function clientWith(response: Response | Error) {
  const fetchImpl = vi.fn(async () => {
    if (response instanceof Error) throw response;
    return response;
  }) as unknown as typeof fetch;
  return { client: createResendClient(TEST_ENV, fetchImpl, BASE), fetchImpl };
}

describe("createResendClient", () => {
  it("sends an email with the key in the Authorization header", async () => {
    const { client, fetchImpl } = clientWith(jsonResponse(200, { id: "e_123" }));
    const result = await client.sendEmail({
      from: "a@example.com",
      to: "b@c.com",
      subject: "s",
      html: "<p>x</p>",
    });
    expect(result).toEqual({ id: "e_123" });
    const [url, init] = (fetchImpl as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(url).toBe(`${BASE}/emails`);
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toBe(`Bearer ${TEST_ENV.resendKey}`);
    expect(init.headers["User-Agent"]).toBeTruthy();
    expect(JSON.parse(init.body)).toEqual({
      from: "a@example.com",
      to: "b@c.com",
      subject: "s",
      html: "<p>x</p>",
    });
  });

  it("builds the receiving list query", async () => {
    const { client, fetchImpl } = clientWith(jsonResponse(200, { data: [] }));
    await client.listReceiving({ limit: 100, after: "e_9" });
    const [url] = (fetchImpl as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(url).toBe(`${BASE}/emails/receiving?limit=100&after=e_9`);
  });

  it("encodes a message id", async () => {
    const { client, fetchImpl } = clientWith(jsonResponse(200, { id: "e_1" }));
    await client.getReceiving("e_1/../x");
    const [url] = (fetchImpl as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(url).toBe(`${BASE}/emails/receiving/e_1%2F..%2Fx`);
  });

  it("throws UpstreamError with the status and parsed body on failure", async () => {
    const { client } = clientWith(jsonResponse(422, { message: "bad" }));
    const error = await client.listReceiving({ limit: 1 }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(UpstreamError);
    expect((error as UpstreamError).status).toBe(422);
    expect((error as UpstreamError).body).toEqual({ message: "bad" });
  });

  it("throws a transient UpstreamError when the request never completes", async () => {
    const { client } = clientWith(new Error("ECONNREFUSED"));
    const error = await client.listReceiving({ limit: 1 }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(UpstreamError);
    expect((error as UpstreamError).status).toBe(0);
  });

  it("throws on a malformed send response", async () => {
    const { client } = clientWith(jsonResponse(200, { not: "an id" }));
    await expect(
      client.sendEmail({ from: "a@example.com", to: "b@c.com", subject: "s", html: "<p>x</p>" }),
    ).rejects.toBeInstanceOf(UpstreamError);
  });

  it("rejects a non-JSON successful receiving list as upstream_error", async () => {
    const { client } = clientWith(new Response("not json", { status: 200 }));
    const error = await client.listReceiving({ limit: 1 }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(UpstreamError);
    expect((error as UpstreamError).status).toBe(502);
  });

  it("rejects a list response without a data array", async () => {
    const { client } = clientWith(jsonResponse(200, { object: "list" }));
    const error = await client.listReceiving({ limit: 1 }).catch((e: unknown) => e);
    expect((error as UpstreamError).status).toBe(502);
  });

  it("rejects a detail response without an id", async () => {
    const { client } = clientWith(jsonResponse(200, { subject: "no id" }));
    const error = await client.getReceiving("e_1").catch((e: unknown) => e);
    expect((error as UpstreamError).status).toBe(502);
  });

  it("maps a body read failure to a transient upstream error", async () => {
    const broken = new Response(
      new ReadableStream<Uint8Array>({
        pull(controller) {
          controller.error(new Error("socket closed"));
        },
      }),
      { status: 200 },
    );
    const { client } = clientWith(broken);
    const error = await client.listReceiving({ limit: 1 }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(UpstreamError);
    expect((error as UpstreamError).status).toBe(0);
  });
});
