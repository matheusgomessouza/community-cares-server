import { beforeAll, describe, expect, it, vi } from "vitest";
import * as jose from "jose";

// No REFRESH_SECRET_KEY: auth-tokens.ts then signs both tokens with
// AUTH_SECRET_KEY. That is the case the typ header must cover.
vi.mock("env.js", () => ({ envs: {} }));
vi.mock("api/repositories/admin-users-repository.js", () => ({
	AdminUsersRepository: class {
		findByUsername = async (username: string) => ({
			name: "Ana Admin",
			username,
			passwordChangedAt: null,
		});
	},
}));

const sharedKey = "shared-key-for-both-tokens";
let tokens: typeof import("./auth-tokens.js");
let verifyAdminRequest: typeof import("api/lib/admin-auth.js").verifyAdminRequest;

beforeAll(async () => {
	process.env.AUTH_SECRET_KEY = sharedKey;
	tokens = await import("./auth-tokens.js");
	({ verifyAdminRequest } = await import("api/lib/admin-auth.js"));
});

describe("access and refresh tokens that share one key", () => {
	it("marks each token with its typ header", async () => {
		const access = await tokens.createAccessToken({ sub: "admin" });
		const refresh = await tokens.createRefreshToken({ sub: "admin" });
		expect(jose.decodeProtectedHeader(access).typ).toBe("at+jwt");
		expect(jose.decodeProtectedHeader(refresh).typ).toBe("refresh+jwt");
	});

	it("accepts a refresh token", async () => {
		const refresh = await tokens.createRefreshToken({ sub: "admin" });
		expect(await tokens.verifyRefreshToken(refresh)).toMatchObject({
			sub: "admin",
		});
	});

	it.each(["%", "*", " "])(
		"refuses a refresh token with %j after the signature",
		async (suffix) => {
			// jose 5 decodes base64url with Buffer, which skips characters
			// outside the alphabet, so this copy verified like the original.
			const refresh = await tokens.createRefreshToken({ sub: "admin" });
			expect(
				await tokens.verifyRefreshToken(refresh + suffix),
			).toBeNull();
		},
	);

	it("refuses a refresh token with another last character that gives the same bytes", async () => {
		const refresh = await tokens.createRefreshToken({ sub: "admin" });
		const alphabet =
			"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
		// An HS256 signature is 32 bytes, so its last character carries 2
		// unused bits. The next character of the alphabet gives the same bytes.
		const copy =
			refresh.slice(0, -1) +
			alphabet[alphabet.indexOf(refresh.at(-1)!) + 1];

		expect(Buffer.from(copy.split(".")[2], "base64url")).toEqual(
			Buffer.from(refresh.split(".")[2], "base64url"),
		);
		expect(await tokens.verifyRefreshToken(refresh)).not.toBeNull();
		expect(await tokens.verifyRefreshToken(copy)).toBeNull();
	});

	it("signs 2 different refresh tokens in the same second", async () => {
		vi.useFakeTimers({ now: new Date("2026-12-10T12:00:00Z") });
		try {
			const first = await tokens.createRefreshToken({ sub: "admin" });
			const second = await tokens.createRefreshToken({ sub: "admin" });
			expect(second).not.toBe(first);
			expect(jose.decodeJwt(first).jti).toEqual(expect.any(String));
		} finally {
			vi.useRealTimers();
		}
	});

	it("refuses an access token as a refresh token", async () => {
		const access = await tokens.createAccessToken({ sub: "admin" });
		expect(await tokens.verifyRefreshToken(access)).toBeNull();
	});

	it("refuses an admin refresh token as an admin access token", async () => {
		const refresh = await tokens.createRefreshToken({
			sub: "admin",
			role: "admin",
		});
		expect(await verifyAdminRequest(`Bearer ${refresh}`)).toMatchObject({
			status: 401,
		});
	});

	it("accepts an admin access token", async () => {
		const access = await tokens.createAccessToken({
			sub: "admin",
			role: "admin",
		});
		expect(await verifyAdminRequest(`Bearer ${access}`)).toEqual({
			ok: true,
			admin: { name: "Ana Admin", username: "admin" },
		});
	});

	it("refuses a refresh token without the typ header", async () => {
		const old = await new jose.SignJWT({ sub: "github:1" })
			.setProtectedHeader({ alg: "HS256" })
			.setIssuedAt()
			.setExpirationTime("30d")
			.sign(new TextEncoder().encode(sharedKey));
		expect(await tokens.verifyRefreshToken(old)).toBeNull();
	});

	it("refuses a refresh token without exp", async () => {
		const forever = await new jose.SignJWT({ sub: "github:1" })
			.setProtectedHeader({ alg: "HS256", typ: "refresh+jwt" })
			.sign(new TextEncoder().encode(sharedKey));
		expect(await tokens.verifyRefreshToken(forever)).toBeNull();
	});
});
