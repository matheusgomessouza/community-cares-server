import { Request, Response } from "express";
import type { JWTPayload } from "jose";
import { logger } from "api/lib/logger.js";
import {
	verifyRefreshToken,
	createAccessToken,
	createRefreshToken,
	setRefreshCookie,
	clearRefreshCookie,
} from "api/services/auth-tokens.js";
import { dbErrorSummary } from "api/lib/db-error.js";
import {
	RefreshTokensRepository,
	isAccountGone,
} from "api/repositories/refresh-tokens-repository.js";

// The new tokens get only the profile of the GitHub or Google sign-in. Before,
// they got only sub and role, so /auth/me lost the name after the 1st refresh.
const PROFILE_CLAIMS = [
	"sub",
	"provider",
	"providerId",
	"name",
	"avatar_url",
	"email",
] as const;

function profileClaims(payload: JWTPayload): JWTPayload {
	const claims: JWTPayload = {};
	for (const key of PROFILE_CLAIMS) {
		if (payload[key] !== undefined) claims[key] = payload[key];
	}
	return claims;
}

function getCookies(req: Request) {
	if (req.cookies) return req.cookies;
	const list: Record<string, string> = {};
	const cookieHeader = req.headers.cookie;
	if (!cookieHeader) return list;

	cookieHeader.split(";").forEach(function (cookie) {
		const parts = cookie.split("=");
		const name = parts[0]?.trim();
		const rest = parts.slice(1);
		if (!name) return;
		const value = rest.join("=").trim();
		if (!value) return;
		// A malformed escape (Cookie: a=%) made decodeURIComponent throw and
		// stopped the process. jose can accept the raw value as a valid JWT,
		// so the exact match in the refresh store is the check that rejects it.
		try {
			list[name] = decodeURIComponent(value);
		} catch {
			list[name] = value;
		}
	});
	return list;
}

export class RefreshTokenController {
	async refresh(req: Request, res: Response) {
		const repo = new RefreshTokensRepository();
		const cookies = getCookies(req);
		const cookieToken = cookies.refresh;
		const bodyToken = req.body?.refresh_token;
		const token = cookieToken || bodyToken;

		if (!token) {
			return res
				.status(401)
				.json({ message: "No refresh token provided" });
		}

		const payload = await verifyRefreshToken(token);
		if (!payload) {
			return res.status(401).json({ message: "Invalid refresh token" });
		}

		// Only the user sign-ins create refresh tokens, and their tokens have
		// no role. The admin sign-in stopped giving one in #38. A role here can
		// only come from an older admin token, and a refresh must not turn it
		// into a new admin access token.
		if ("role" in payload || typeof payload.sub !== "string") {
			await repo.revoke(token);
			return res.status(401).json({ message: "Invalid refresh token" });
		}

		const claims = profileClaims(payload);
		const accessToken = await createAccessToken(claims);
		const newRefreshToken = await createRefreshToken(claims);

		let rotated;
		try {
			rotated = await repo.rotate(token, newRefreshToken, payload.sub);
		} catch (error) {
			// The lock orders this refresh with DELETE /me, so P2003 means
			// that another path removed the account.
			if (isAccountGone(error)) {
				return res
					.status(401)
					.json({ message: "Refresh token revoked" });
			}
			logger.error(
				{ db: dbErrorSummary(error) },
				"Could not save the refresh token",
			);
			return res.status(500).json({ message: "Server error" });
		}
		if (!rotated) {
			return res.status(401).json({ message: "Refresh token revoked" });
		}

		if (cookieToken) {
			setRefreshCookie(res, newRefreshToken);
		}

		return res.status(200).json({
			access_token: accessToken,
			refresh_token: newRefreshToken,
		});
	}

	async logout(req: Request, res: Response) {
		const repo = new RefreshTokensRepository();
		const cookies = getCookies(req);
		const cookieToken = cookies.refresh;
		const bodyToken = req.body?.refresh_token;
		const token = cookieToken || bodyToken;
		if (token) await repo.revoke(token);
		clearRefreshCookie(res);
		return res.status(200).json({ message: "Logged out" });
	}

	async me(req: Request, res: Response) {
		try {
			const repo = new RefreshTokensRepository();
			const cookies = getCookies(req);
			const cookieToken = cookies.refresh;
			if (!cookieToken) {
				return res.status(401).json({ message: "Not authenticated" });
			}

			const payload = await verifyRefreshToken(cookieToken);
			if (!payload) {
				return res
					.status(401)
					.json({ message: "Invalid refresh token" });
			}

			const revoked = await repo.isRevoked(cookieToken);
			if (revoked) {
				return res
					.status(401)
					.json({ message: "Refresh token revoked" });
			}

			// Normalize payload fields you expect. Ajuste nomes conforme o que você inclui no createRefreshToken.
			const user = {
				id:
					(payload.sub as string) ||
					(payload.userId as string) ||
					undefined,
				name: (payload.name as string) || undefined,
				avatar_url: (payload.avatar_url as string) || undefined,
				provider: (payload.provider as string) || undefined,
				email: (payload.email as string) || undefined,
			};

			return res.status(200).json(user);
		} catch (err) {
			logger.error({ err }, "RefreshTokenController.me error");
			return res.status(500).json({ message: "Server error" });
		}
	}
}
