import { beforeAll, describe, expect, it } from "vitest";
import * as jose from "jose";

import { verifyAdminRequest } from "./admin-auth.js";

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

	it("accepts an admin token", async () => {
		const token = await sign({ sub: "admin", role: "admin" });
		expect(await verifyAdminRequest(`Bearer ${token}`)).toEqual({
			ok: true,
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
