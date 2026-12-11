// The access and the refresh token can share one key: auth-tokens.ts falls
// back to AUTH_SECRET_KEY when REFRESH_SECRET_KEY is not set. The typ header
// keeps a 30-day refresh token from passing as an access token.
export const ACCESS_TOKEN_TYP = "at+jwt";
export const REFRESH_TOKEN_TYP = "refresh+jwt";

/**
 * jose 5 decodes base64url with Buffer, which skips characters outside the
 * alphabet and ignores the unused bits of the last character. So a valid
 * token plus "%", or with another last character that gives the same bytes,
 * also verifies, and the refresh store, which matches the exact string,
 * would miss that copy. Each part must encode back to the same text.
 */
export function isCompactJws(token: unknown): token is string {
	if (
		typeof token !== "string" ||
		!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)
	) {
		return false;
	}
	return token
		.split(".")
		.every(
			(part) =>
				Buffer.from(part, "base64url").toString("base64url") === part,
		);
}
