import * as jose from "jose";
import { ACCESS_TOKEN_TYP, isCompactJws } from "api/lib/token-types.js";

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

	return { ok: true };
}
