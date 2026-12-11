import type { CorsOptionsDelegate, CorsRequest } from "cors";

import { logger } from "api/lib/logger.js";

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
 * The public site and the admin both call the API from the browser. The cors
 * package matches each entry exactly, so the list keeps only the origin of
 * each variable, without a trailing slash or a path.
 *
 * Only the site gets credentials. Its refresh cookie uses SameSite=None, so
 * any origin with credentials can read /auth/refresh. The admin keeps its
 * token in its own httpOnly cookie and sends no credentials to the API.
 */
export function corsOptions(
	frontendOrigin: string | undefined,
	adminFrontendUrl: string | undefined,
	warn: Warn = warnInvalid,
): CorsOptionsDelegate<CorsRequest> {
	const site = originOf("FRONTEND_ORIGIN", frontendOrigin, warn);
	const admin = originOf("ADMIN_FRONTEND_URL", adminFrontendUrl, warn);
	// A list, also when it is empty, keeps Vary: Origin on every answer.
	const allowed = [
		...new Set([site, admin].filter((origin) => origin !== null)),
	] as string[];

	return (req, callback) => {
		callback(null, {
			origin: allowed,
			credentials: site !== null && req.headers.origin === site,
		});
	};
}
