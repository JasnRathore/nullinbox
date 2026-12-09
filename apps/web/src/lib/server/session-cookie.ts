/** The httpOnly session cookie the web app uses. */
export const SESSION_COOKIE = "ni_session";

/** Cookie attributes. `secure` is on in production so local dev over http works. */
export function sessionCookieOptions(maxAge: number) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/",
    maxAge,
  };
}

/** Read the session token from a request's cookie header. */
export function readSessionCookie(request: Request): string | null {
  const header = request.headers.get("cookie");
  if (header === null) return null;
  for (const part of header.split(";")) {
    const [name, ...value] = part.trim().split("=");
    if (name === SESSION_COOKIE) {
      const token = value.join("=");
      return token.length > 0 ? decodeURIComponent(token) : null;
    }
  }
  return null;
}