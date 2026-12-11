import type { JWTPayload } from "jose";

/**
 * Admin tokens carry the password version in the "pwv" claim. A reset
 * changes passwordChangedAt, so every token of the old password fails,
 * whatever second it was signed in. A check on iat could not do that: iat
 * has whole seconds, and a client that refreshes in a loop always holds a
 * token from the second of the reset.
 */
export function passwordVersion(admin: {
	passwordChangedAt: Date | null;
}): number {
	return admin.passwordChangedAt?.getTime() ?? 0;
}

/**
 * A token signed before the claim existed counts as version 0, so it stays
 * valid only while the admin has never reset the password.
 */
export function matchesPasswordVersion(
	payload: JWTPayload,
	admin: { passwordChangedAt: Date | null },
): boolean {
	const claimed = payload.pwv === undefined ? 0 : payload.pwv;
	return claimed === passwordVersion(admin);
}
