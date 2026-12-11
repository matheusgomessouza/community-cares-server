const LOCAL_FRONTEND = "http://localhost:3000";

function originOf(value: string | undefined): string | null {
	if (!value) return null;

	try {
		const { origin } = new URL(value);
		return origin === "null" ? null : origin;
	} catch {
		return null;
	}
}

/**
 * The public site and the admin both call the API from the browser with
 * credentials. The cors package matches each entry exactly, so a trailing
 * slash or a path in a variable would block every request from that site.
 */
export function allowedOrigins(
	frontendOrigin: string | undefined,
	adminFrontendUrl: string | undefined,
): string[] {
	const origins = [
		originOf(frontendOrigin),
		originOf(adminFrontendUrl),
	].filter((origin): origin is string => origin !== null);

	return origins.length > 0 ? [...new Set(origins)] : [LOCAL_FRONTEND];
}
