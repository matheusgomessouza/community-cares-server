import * as jose from "jose";
import { ACCESS_TOKEN_TYP, isCompactJws } from "api/lib/token-types.js";
import { AdminUsersRepository } from "api/repositories/admin-users-repository.js";

export type AdminCheck =
	| { ok: true }
	| { ok: false; status: 401 | 403; message: string };

/**
 * A valid signature is not enough: the GitHub and Google sign-ins of the app
 * users also get an access token signed with AUTH_SECRET_KEY. Only the admin
 * sign-in puts role "admin" in the token (api/controllers/admin-users-controller.ts),
 * and /auth/refresh copies the role to the new token.
 */
export async function verifyAdminRequest(
	authorization: string | undefined,
): Promise<AdminCheck> {
	if (!authorization || !authorization.startsWith("Bearer ")) {
		return { ok: false, status: 401, message: "Unauthorized" };
	}

	const token = authorization.slice(7);
	if (!isCompactJws(token)) {
		return { ok: false, status: 401, message: "Unauthorized" };
	}

	const secret = new TextEncoder().encode(process.env.AUTH_SECRET_KEY);

	let payload: jose.JWTPayload;
	try {
		({ payload } = await jose.jwtVerify(token, secret, {
			algorithms: ["HS256"],
			typ: ACCESS_TOKEN_TYP,
			requiredClaims: ["exp"],
		}));
	} catch {
		return { ok: false, status: 401, message: "Unauthorized" };
	}

	if (payload.role !== "admin") {
		return { ok: false, status: 403, message: "Forbidden" };
	}

	// The access token has no revocation list, so before this check a token
	// of the old password worked for up to 15 min after a password reset.
	const admin =
		typeof payload.sub === "string"
			? await new AdminUsersRepository().findByUsername(payload.sub)
			: null;
	if (!admin || issuedBefore(payload.iat, admin.passwordChangedAt)) {
		return { ok: false, status: 401, message: "Unauthorized" };
	}

	return { ok: true };
}

/**
 * iat has whole seconds. A token from the second of the reset stays valid,
 * so a sign-in right after the reset does not get 401 for 15 min.
 */
function issuedBefore(iat: number | undefined, changedAt: Date | null) {
	if (!changedAt) return false;
	if (typeof iat !== "number") return true;
	return iat < Math.floor(changedAt.getTime() / 1000);
}
