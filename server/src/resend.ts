import { UpstreamError } from "./errors.js";
import type {
  Env,
  Json,
  ReceivingListParams,
  ResendClient,
  SendInput,
} from "./types.js";

const DEFAULT_BASE_URL = "https://api.resend.com";
const REQUEST_TIMEOUT_MS = 15_000;

/**
 * Thin Resend client over the REST API.
 *
 * The key lives in the `Authorization` header and is never returned, logged, or
 * echoed into an error. `baseUrl` and `fetchImpl` are injectable so tests can
 * point the client at a local mock.
 */
export function createResendClient(
  env: Env,
  fetchImpl: typeof fetch = fetch,
  baseUrl: string = DEFAULT_BASE_URL,
): ResendClient {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${env.resendKey}`,
    "User-Agent": "nullinbox-hono/0.1",
    "Content-Type": "application/json",
  };

  async function request(path: string, init?: RequestInit): Promise<Json> {
    let response: Response;
    try {
      response = await fetchImpl(`${baseUrl}${path}`, {
        ...init,
        headers,
        signal: init?.signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      // A DNS, TLS, connection, or timeout failure. Status 0 marks it transient.
      throw new UpstreamError(0, undefined);
    }

    let text: string;
    try {
      text = await response.text();
    } catch {
      // The connection dropped after headers. Treat it as transient.
      throw new UpstreamError(0, undefined);
    }

    let body: Json = null;
    if (text.length > 0) {
      try {
        body = JSON.parse(text) as Json;
      } catch {
        body = null;
      }
    }

    if (!response.ok) {
      throw new UpstreamError(response.status, body);
    }
    return body;
  }

  function asObject(value: Json): Record<string, Json> | null {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      return null;
    }
    return value;
  }

  function invalidResponse(what: string): UpstreamError {
    return new UpstreamError(502, {
      name: "invalid_response",
      message: `Resend returned an unexpected ${what} response`,
    });
  }

  return {
    async listReceiving({ limit, after }: ReceivingListParams) {
      const query = new URLSearchParams({ limit: String(limit) });
      if (after !== undefined && after !== "") {
        query.set("after", after);
      }
      const data = await request(`/emails/receiving?${query.toString()}`);
      const object = asObject(data);
      if (object === null || !Array.isArray(object.data)) {
        throw invalidResponse("receiving list");
      }
      return data;
    },

    async getReceiving(id: string) {
      const data = await request(`/emails/receiving/${encodeURIComponent(id)}`);
      const object = asObject(data);
      if (object === null || typeof object.id !== "string") {
        throw invalidResponse("receiving message");
      }
      return data;
    },

    async sendEmail(input: SendInput) {
      const payload: Record<string, Json> = {
        from: input.from,
        to: input.to,
        subject: input.subject,
        html: input.html,
      };
      if (input.text !== undefined && input.text !== "") {
        payload.text = input.text;
      }
      const data = await request("/emails", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      if (data === null || typeof data !== "object" || Array.isArray(data)) {
        throw new UpstreamError(502, {
          name: "invalid_response",
          message: "Resend returned an unexpected response",
        });
      }
      const id = data.id;
      if (typeof id !== "string" || id.length === 0) {
        throw new UpstreamError(502, {
          name: "invalid_response",
          message: "Resend returned an unexpected response",
        });
      }
      return { id };
    },
  };
}
