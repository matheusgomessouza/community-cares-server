import * as jose from "jose";
import type { User } from "@prisma/client";
import { ACCESS_TOKEN_TYP, isCompactJws } from "api/lib/token-types.js";
import { UsersRepository } from "api/repositories/users-repository.js";

export type UserCheck =
	| { ok: true; user: User; subject: string }
	| {
			ok: false;
			status: 401 | 403;
			body: { message: string; code?: string };
	  };

// Only the mobile GitHub sign-in creates a user record. The web sign-ins
// (github: and google:) get the same token type, but they have no account.
const MOBILE_SUBJECT = /^github:(\d{1,20})$/;

// The GitHub user id of a subject that can own a mobile account.
export function mobileProviderUserId(subject: string): string | undefined {
	return MOBILE_SUBJECT.exec(subject)?.[1];
}

function unauthorized(): UserCheck {
	return { ok: false, status: 401, body: { message: "Unauthorized" } };
}

export function noAccount(): Extract<UserCheck, { ok: false }> {
	return {
		ok: false,
		status: 403,
		body: {
			message:
				"Sign in again in the mobile app and confirm that you are 18 or older.",
			code: "adult_confirmation_required",
		},
	};
}

export async function verifyUserRequest(
	authorization: string | undefined,
): Promise<UserCheck> {
	if (!authorization || !authorization.startsWith("Bearer ")) {
		return unauthorized();
	}

	const token = authorization.slice(7);
	if (!isCompactJws(token)) return unauthorized();

	const secret = new TextEncoder().encode(process.env.AUTH_SECRET_KEY);

	let payload: jose.JWTPayload;
	try {
		({ payload } = await jose.jwtVerify(token, secret, {
			algorithms: ["HS256"],
			typ: ACCESS_TOKEN_TYP,
			requiredClaims: ["exp", "sub"],
		}));
	} catch {
		return unauthorized();
	}

	// An admin token has a role and the admin username as sub. It must not
	// open the account of a user whose provider id looks the same.
	if ("role" in payload || typeof payload.sub !== "string") {
		return unauthorized();
	}

	const providerUserId = mobileProviderUserId(payload.sub);
	if (!providerUserId) return noAccount();

	const user = await new UsersRepository().findByProvider(
		"github",
		providerUserId,
	);
	if (!user) return noAccount();

	return { ok: true, user, subject: payload.sub };
}
