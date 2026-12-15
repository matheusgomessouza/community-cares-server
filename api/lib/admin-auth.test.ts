import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import * as jose from "jose";

import { verifyAdminRequest } from "./admin-auth.js";

const hoisted = vi.hoisted(() => ({ findByUsername: vi.fn() }));

vi.mock("api/repositories/admin-users-repository.js", () => ({
	AdminUsersRepository: class {
		findByUsername = hoisted.findByUsername;
	},
}));

const secret = new TextEncoder().encode("admin-auth-test-secret");

async function sign(
	payload: jose.JWTPayload,
	expiresIn = "15m",
	key = secret,
	typ: string | null = "at+jwt",
) {
	return new jose.SignJWT(payload)
		.setProtectedHeader({ alg: "HS256", ...(typ ? { typ } : {}) })
		.setIssuedAt()
		.setExpirationTime(expiresIn)
		.sign(key);
}

describe("verifyAdminRequest", () => {
	beforeAll(() => {
		process.env.AUTH_SECRET_KEY = "admin-auth-test-secret";
	});

	beforeEach(() => {
		hoisted.findByUsername.mockReset();
		hoisted.findByUsername.mockResolvedValue({
			name: "Ana Admin",
			username: "admin",
			email: "ana@example.com",
			password: "argon2-hash",
			passwordChangedAt: null,
		});
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("returns 401 for a token signed before the last password reset", async () => {
		vi.useFakeTimers({ now: new Date("2026-12-11T12:00:00.200Z") });
		const token = await sign({ sub: "admin", role: "admin" });
		hoisted.findByUsername.mockResolvedValue({
			username: "admin",
			passwordChangedAt: new Date("2026-12-11T12:05:00.000Z"),
		});
		vi.setSystemTime(new Date("2026-12-11T12:06:00.000Z"));

		expect(await verifyAdminRequest(`Bearer ${token}`)).toEqual({
			ok: false,
			status: 401,
			message: "Unauthorized",
		});
		expect(hoisted.findByUsername).toHaveBeenCalledWith("admin");
	});

	it("accepts a token with the password version of the last reset", async () => {
		const changedAt = new Date("2026-12-11T12:00:00.900Z");
		hoisted.findByUsername.mockResolvedValue({
			name: "Ana Admin",
			username: "admin",
			passwordChangedAt: changedAt,
		});
		vi.useFakeTimers({ now: new Date("2026-12-11T12:00:00.950Z") });
		const token = await sign({
			sub: "admin",
			role: "admin",
			pwv: changedAt.getTime(),
		});

		expect(await verifyAdminRequest(`Bearer ${token}`)).toEqual({
			ok: true,
			admin: { name: "Ana Admin", username: "admin" },
		});
	});

	it("returns 401 for a token signed after the reset with the old password version", async () => {
		const changedAt = new Date("2026-12-11T12:00:00.900Z");
		hoisted.findByUsername.mockResolvedValue({
			username: "admin",
			passwordChangedAt: changedAt,
		});
		vi.useFakeTimers({ now: new Date("2026-12-11T12:00:01.500Z") });
		const oldVersion = await sign({ sub: "admin", role: "admin", pwv: 0 });
		const noVersion = await sign({ sub: "admin", role: "admin" });
		const textVersion = await sign({
			sub: "admin",
			role: "admin",
			pwv: String(changedAt.getTime()),
		});

		for (const token of [oldVersion, noVersion, textVersion]) {
			expect(await verifyAdminRequest(`Bearer ${token}`)).toEqual({
				ok: false,
				status: 401,
				message: "Unauthorized",
			});
		}
	});

	it("returns 401 for a token without iat after a password reset", async () => {
		hoisted.findByUsername.mockResolvedValue({
			username: "admin",
			passwordChangedAt: new Date("2026-12-01T00:00:00.000Z"),
		});
		const token = await new jose.SignJWT({ sub: "admin", role: "admin" })
			.setProtectedHeader({ alg: "HS256", typ: "at+jwt" })
			.setExpirationTime("15m")
			.sign(secret);

		expect(await verifyAdminRequest(`Bearer ${token}`)).toMatchObject({
			ok: false,
			status: 401,
		});
	});

	it("returns 401 for the token of an admin that no longer exists", async () => {
		hoisted.findByUsername.mockResolvedValue(null);
		const token = await sign({ sub: "admin", role: "admin" });

		expect(await verifyAdminRequest(`Bearer ${token}`)).toMatchObject({
			ok: false,
			status: 401,
		});
	});

	it("reads the database only for a valid admin token", async () => {
		const user = await sign({ sub: "github:1", provider: "github" });
		const forged = await sign(
			{ sub: "admin", role: "admin" },
			"15m",
			new TextEncoder().encode("other"),
		);

		await verifyAdminRequest(`Bearer ${user}`);
		await verifyAdminRequest(`Bearer ${forged}`);

		expect(hoisted.findByUsername).not.toHaveBeenCalled();
	});

	it("accepts an admin token", async () => {
		const token = await sign({ sub: "admin", role: "admin" });
		expect(await verifyAdminRequest(`Bearer ${token}`)).toEqual({
			ok: true,
			admin: { name: "Ana Admin", username: "admin" },
		});
	});

	it("returns 403 for the token of a GitHub app user", async () => {
		const token = await sign({
			sub: "github:1",
			provider: "github",
			name: "Ana",
		});
		expect(await verifyAdminRequest(`Bearer ${token}`)).toMatchObject({
			ok: false,
			status: 403,
		});
	});

	it.each([
		["no header", undefined],
		["no Bearer prefix", "Basic abc"],
		["a malformed token", "Bearer abc"],
	])("returns 401 for %s", async (_name, header) => {
		expect(await verifyAdminRequest(header)).toMatchObject({
			ok: false,
			status: 401,
		});
	});

	it("returns 401 for an admin token with % after the signature", async () => {
		const token = await sign({ sub: "admin", role: "admin" });
		expect(await verifyAdminRequest(`Bearer ${token}%`)).toMatchObject({
			ok: false,
			status: 401,
		});
	});

	it("returns 401 for an expired admin token", async () => {
		const token = await sign({ role: "admin" }, "-1s");
		expect(await verifyAdminRequest(`Bearer ${token}`)).toMatchObject({
			status: 401,
		});
	});

	it("returns 401 for an admin token signed with another key", async () => {
		const token = await sign(
			{ role: "admin" },
			"15m",
			new TextEncoder().encode("another-key"),
		);
		expect(await verifyAdminRequest(`Bearer ${token}`)).toMatchObject({
			status: 401,
		});
	});

	it("returns 401 for an admin refresh token signed with the same key", async () => {
		const token = await sign(
			{ sub: "admin", role: "admin" },
			"30d",
			secret,
			"refresh+jwt",
		);
		expect(await verifyAdminRequest(`Bearer ${token}`)).toMatchObject({
			status: 401,
		});
	});

	it("returns 401 for an admin token without the typ header", async () => {
		const token = await sign(
			{ sub: "admin", role: "admin" },
			"30d",
			secret,
			null,
		);
		expect(await verifyAdminRequest(`Bearer ${token}`)).toMatchObject({
			status: 401,
		});
	});

	it("returns 401 for an admin token without exp", async () => {
		const token = await new jose.SignJWT({ sub: "admin", role: "admin" })
			.setProtectedHeader({ alg: "HS256", typ: "at+jwt" })
			.setIssuedAt()
			.sign(secret);
		expect(await verifyAdminRequest(`Bearer ${token}`)).toMatchObject({
			status: 401,
		});
	});

	it("returns 401 for an unsigned token with role admin", async () => {
		const token = new jose.UnsecuredJWT({ role: "admin" }).encode();
		expect(await verifyAdminRequest(`Bearer ${token}`)).toMatchObject({
			status: 401,
		});
	});
});
