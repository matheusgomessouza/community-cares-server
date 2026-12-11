import { logger } from "api/lib/logger.js";

const LOCAL_FRONTEND = "http://localhost:3000";

type Warn = (name: string) => void;

const warnInvalid: Warn = (name) =>
	logger.warn({ variable: name }, "CORS ignores a value that is not a URL");

function originOf(
	name: string,
	value: string | undefined,
	warn: Warn,
): string | null {
	if (!value) return null;

	try {
		const { origin } = new URL(value);
		if (origin !== "null") return origin;
	} catch {
		// The warning below covers a value that is not a URL.
	}

	warn(name);
	return null;
}

/**
 * The public site and the admin both call the API from the browser with
 * credentials. The cors package matches each entry exactly, so a trailing
 * slash or a path in a variable would block every request from that site.
 */
export function allowedOrigins(
	frontendOrigin: string | undefined,
	adminFrontendUrl: string | undefined,
	warn: Warn = warnInvalid,
): string[] {
	const origins = [
		originOf("FRONTEND_ORIGIN", frontendOrigin, warn),
		originOf("ADMIN_FRONTEND_URL", adminFrontendUrl, warn),
	].filter((origin): origin is string => origin !== null);

	return origins.length > 0 ? [...new Set(origins)] : [LOCAL_FRONTEND];
}
