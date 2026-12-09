/**
 * Typed errors. Each crosses exactly one boundary:
 * - `ConfigError` is thrown while parsing the environment.
 * - `ApiError` is thrown by request handlers and carries the public error contract.
 * - `UpstreamError` wraps a failed Resend response.
 * The error contract is mapped to a JSON envelope in `http.ts`; nothing here
 * embeds a secret value.
 */

export class ConfigError extends Error {
  readonly variables: readonly string[];

  constructor(variables: readonly string[], message: string) {
    super(message);
    this.name = "ConfigError";
    this.variables = variables;
  }
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

export class UpstreamError extends Error {
  /** HTTP status from Resend, or 0 when the request never completed. */
  readonly status: number;
  readonly body: unknown;

  constructor(status: number, body: unknown) {
    super("Upstream request failed");
    this.name = "UpstreamError";
    this.status = status;
    this.body = body;
  }
}
