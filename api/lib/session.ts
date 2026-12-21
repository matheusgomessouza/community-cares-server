import { Request } from "express";
import { verifyRefreshToken } from "api/services/auth-tokens.js";
import {
	RefreshTokensRepository,
	hashRefreshToken,
} from "api/repositories/refresh-tokens-repository.js";

function getCookie(req: Request, name: string): string | undefined {
	const header = req.headers.cookie;
	if (!header) return undefined;

	for (const part of header.split(";")) {
		const separator = part.indexOf("=");
		if (separator === -1) continue;

		const key = part.slice(0, separator).trim();
		if (key !== name) continue;

		const value = part.slice(separator + 1).trim();
		// A malformed escape made decodeURIComponent throw and stopped the
		// process. jose can accept the raw value as a valid JWT, so the exact
		// match in the refresh store is the check that rejects it.
		try {
			return decodeURIComponent(value);
		} catch {
			return value;
		}
	}

	return undefined;
}

export function getBearerToken(req: Request): string | undefined {
	const header = req.headers.authorization;
	if (!header?.startsWith("Bearer ")) return undefined;

	const token = header.slice("Bearer ".length).trim();

	return token || undefined;
}

/**
 * The web app signs in through the OAuth code flow and receives the refresh
 * token in an httpOnly cookie. That cookie is the session for the browser; the
 * Bearer path stays for clients that hold a provider token.
 */
export async function hasValidSession(req: Request): Promise<boolean> {
	return (await validSession(req)) !== null;
}

export async function validSession(
	req: Request,
): Promise<{ subject: string | undefined; tokenHash: string } | null> {
	const token = getCookie(req, "refresh");
	if (!token) return null;

	const payload = await verifyRefreshToken(token);
	if (!payload) return null;

	const repo = new RefreshTokensRepository();
	if (await repo.isRevoked(token)) return null;

	return {
		subject: typeof payload.sub === "string" ? payload.sub : undefined,
		tokenHash: hashRefreshToken(token),
	};
}
