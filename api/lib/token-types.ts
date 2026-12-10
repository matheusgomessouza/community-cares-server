// The access and the refresh token can share one key: auth-tokens.ts falls
// back to AUTH_SECRET_KEY when REFRESH_SECRET_KEY is not set. The typ header
// keeps a 30-day refresh token from passing as an access token.
export const ACCESS_TOKEN_TYP = "at+jwt";
export const REFRESH_TOKEN_TYP = "refresh+jwt";

/**
 * jose 5 decodes base64url with Buffer, which skips characters outside the
 * alphabet. So a valid token plus "%" also verifies, and a list of revoked
 * tokens would miss that copy. A token must be 3 base64url parts.
 */
export function isCompactJws(token: unknown): token is string {
	return (
		typeof token === "string" &&
		/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)
	);
}
