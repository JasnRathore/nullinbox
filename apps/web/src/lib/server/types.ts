/**
 * Shared types. The interfaces here are the seams the app depends on:
 * the routes depend on `UserStore` and `ResendClient`, and tests supply fakes.
 */

/** JSON value, the shape of everything the Resend client returns. */
export type Json =
  | string
  | number
  | boolean
  | null
  | Json[]
  | { [key: string]: Json };

/** Validated server configuration. Values never leave the process. */
export interface Env {
  resendKey: string;
  /** Normalized mail domain: trimmed, no trailing dot, lowercased. */
  domain: string;
  sessionSecret: string;
  sessionTtlSeconds: number;
  tursoUrl: string;
  tursoToken: string;
}

/** One row of the Turso `users` table, parsed into the domain model. */
export interface UserRow {
  id: number;
  username: string;
  passwordHash: string;
  isAdmin: boolean;
  createdAt: string;
}

/** Turso access, limited to the operations the service performs. */
export interface UserStore {
  ping(): Promise<void>;
  ensureSchema(): Promise<void>;
  getUserById(id: number): Promise<UserRow | null>;
  getUserByUsername(username: string): Promise<UserRow | null>;
  listUsers(): Promise<UserRow[]>;
  createUser(
    username: string,
    passwordHash: string,
    isAdmin: boolean,
  ): Promise<UserRow>;
  setAdmin(id: number, isAdmin: boolean): Promise<UserRow | null>;
  setPassword(id: number, passwordHash: string): Promise<boolean>;
  deleteUser(username: string): Promise<boolean>;
  deleteUserById(id: number): Promise<boolean>;
}

export interface SendInput {
  from: string;
  to: string | string[];
  subject: string;
  html: string;
  text?: string;
}

export interface ReceivingListParams {
  limit: number;
  after?: string;
}

/** The Resend surface Hono proxies. Successful calls return the parsed body. */
export interface ResendClient {
  listReceiving(params: ReceivingListParams): Promise<Json>;
  getReceiving(id: string): Promise<Json>;
  sendEmail(input: SendInput): Promise<{ id: string }>;
}

/** Fixed-window limiter for login attempts. */
export interface LoginThrottle {
  check(key: string): boolean;
  fail(key: string): void;
  reset(key: string): void;
}

export interface Deps {
  env: Env;
  users: UserStore;
  resend: ResendClient;
  throttle: LoginThrottle;
}

/** Signed session token payload. Carries no password material. */
export interface SessionClaims {
  sub: string;
  iat: number;
  exp: number;
}
