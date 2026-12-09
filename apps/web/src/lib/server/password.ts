import bcrypt from "bcryptjs";

const BCRYPT_ROUNDS = 12;

/**
 * bcrypt hashes at most 72 bytes and silently ignores the rest, so two
 * passwords that share a 72-byte prefix would hash the same. Reject anything
 * longer at the boundary instead of truncating.
 */
export const MAX_PASSWORD_BYTES = 72;

export function passwordWithinLimit(password: string): boolean {
  return new TextEncoder().encode(password).length <= MAX_PASSWORD_BYTES;
}

/**
 * A valid bcrypt hash of an unrelated string, generated once. Comparing an
 * unknown username's password against it keeps the login response time close
 * to the known-user path, so timing does not reveal whether a username exists.
 * This is a hash, not a secret, and it is not a stored credential.
 */
const DUMMY_HASH =
  "$2b$12$.CSNsPjQt6jJZHGRnLSCt.Tv5ZUMl7BkjT4.N88/U7Bx0mtKl8VMC";

export function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, BCRYPT_ROUNDS);
}

export function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

/** Run one bcrypt comparison to equalize timing when a username is unknown. */
export async function equalizeTiming(password: string): Promise<void> {
  await bcrypt.compare(password, DUMMY_HASH);
}
