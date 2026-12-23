import { randomUUID } from "node:crypto";
import * as jose from "jose";
import { Response } from "express";
import { envs } from "env.js";
import { logger } from "api/lib/logger.js";
import { secretWarnings } from "api/lib/secret-strength.js";
import {
	ACCESS_TOKEN_TYP,
	REFRESH_TOKEN_TYP,
	isCompactJws,
} from "api/lib/token-types.js";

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

// Only production stops, because a local or test secret signs no real session.
// The messages have no part of a secret, so the stop can print them.
const weakSecrets = secretWarnings(rawAccessSecret, envs.REFRESH_SECRET_KEY);
if (weakSecrets.length > 0 && process.env.NODE_ENV === "production") {
	throw new Error(`Weak JWT secrets: ${weakSecrets.join("; ")}`);
}
for (const warning of weakSecrets) {
	logger.warn(warning);
}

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
		// Without jti, a refresh in the same second as the sign-in signed the
		// same token again. The store saved it and then revoked the old one,
		// which was the same key, so the session ended.
		.setJti(randomUUID())
		.setIssuedAt()
		.setExpirationTime(REFRESH_EXPIRES_IN)
		.sign(refreshSecret);
}

export async function verifyRefreshToken(token: string) {
	if (!isCompactJws(token)) return null;

	try {
		const { payload, protectedHeader } = await jose.jwtVerify(
			token,
			refreshSecret,
			{ algorithms: ["HS256"], requiredClaims: ["exp"] },
		);

		// An access token here would turn 15 minutes into a new 30-day
		// session. No transition for tokens without typ: the refresh store is
		// in memory, so a deploy already forgets every older refresh token.
		if (protectedHeader.typ !== REFRESH_TOKEN_TYP) {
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
