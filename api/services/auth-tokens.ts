import * as jose from "jose";
import { Response } from "express";
import { envs } from "env.js";
import { ACCESS_TOKEN_TYP, REFRESH_TOKEN_TYP } from "api/lib/token-types.js";

const ACCESS_EXPIRES_IN = "15m";
const REFRESH_EXPIRES_IN = "30d";

const rawAccessSecret = process.env.AUTH_SECRET_KEY;
if (!rawAccessSecret) {
	throw new Error("AUTH_SECRET_KEY environment variable must be set");
}
const accessSecret = new TextEncoder().encode(rawAccessSecret);

const rawRefreshSecret = envs.REFRESH_SECRET_KEY || process.env.AUTH_SECRET_KEY;
if (!rawRefreshSecret) {
	throw new Error(
		"REFRESH_SECRET_KEY or AUTH_SECRET_KEY environment variable must be set",
	);
}
const refreshSecret = new TextEncoder().encode(rawRefreshSecret);
export async function createAccessToken(payload: jose.JWTPayload = {}) {
	return await new jose.SignJWT(payload)
		.setProtectedHeader({ alg: "HS256", typ: ACCESS_TOKEN_TYP })
		.setIssuedAt()
		.setExpirationTime(ACCESS_EXPIRES_IN)
		.sign(accessSecret);
}

export async function createRefreshToken(payload: jose.JWTPayload = {}) {
	return await new jose.SignJWT(payload)
		.setProtectedHeader({ alg: "HS256", typ: REFRESH_TOKEN_TYP })
		.setIssuedAt()
		.setExpirationTime(REFRESH_EXPIRES_IN)
		.sign(refreshSecret);
}

export async function verifyRefreshToken(token: string) {
	try {
		const { payload, protectedHeader } = await jose.jwtVerify(
			token,
			refreshSecret,
			{ algorithms: ["HS256"], requiredClaims: ["exp"] },
		);

		// Refresh tokens signed before the typ header have no typ and live up
		// to 30 days, so a missing typ still passes. An access token never
		// does: it would turn a 15-minute token into a new 30-day session.
		if (
			protectedHeader.typ !== undefined &&
			protectedHeader.typ !== REFRESH_TOKEN_TYP
		) {
			return null;
		}

		return payload;
	} catch (err) {
		return null;
	}
}

export function setRefreshCookie(res: Response, token: string) {
	const maxAge = 30 * 24 * 60 * 60 * 1000; // 30 days
	const isProduction = process.env.NODE_ENV === "production";
	res.cookie("refresh", token, {
		httpOnly: true,
		secure: isProduction,
		// SameSite=None needs Secure, so local http keeps Lax.
		sameSite: isProduction ? "none" : "lax",
		path: "/",
		maxAge,
	});
}

export function clearRefreshCookie(res: Response) {
	const isProduction = process.env.NODE_ENV === "production";
	res.clearCookie("refresh", {
		httpOnly: true,
		secure: isProduction,
		sameSite: isProduction ? "none" : "lax",
		path: "/",
	});
}
