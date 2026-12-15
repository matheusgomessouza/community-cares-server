// HS256 uses a key of 256 bits. A shorter secret lets a person who holds one
// signed token test keys offline until the signature matches.
export const MIN_SECRET_BYTES = 32;

export function secretWarnings(
	accessSecret: string,
	refreshSecret: string | undefined,
): string[] {
	const warnings: string[] = [];
	if (new TextEncoder().encode(accessSecret).length < MIN_SECRET_BYTES) {
		warnings.push(
			`AUTH_SECRET_KEY has fewer than ${MIN_SECRET_BYTES} bytes`,
		);
	}
	if (!refreshSecret) {
		warnings.push(
			"REFRESH_SECRET_KEY is empty, so refresh tokens use AUTH_SECRET_KEY",
		);
	} else if (refreshSecret === accessSecret) {
		warnings.push("REFRESH_SECRET_KEY is equal to AUTH_SECRET_KEY");
	} else if (
		new TextEncoder().encode(refreshSecret).length < MIN_SECRET_BYTES
	) {
		warnings.push(
			`REFRESH_SECRET_KEY has fewer than ${MIN_SECRET_BYTES} bytes`,
		);
	}
	return warnings;
}
