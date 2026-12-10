// The access and the refresh token can share one key: auth-tokens.ts falls
// back to AUTH_SECRET_KEY when REFRESH_SECRET_KEY is not set. The typ header
// keeps a 30-day refresh token from passing as an access token.
export const ACCESS_TOKEN_TYP = "at+jwt";
export const REFRESH_TOKEN_TYP = "refresh+jwt";
