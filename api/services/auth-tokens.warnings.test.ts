import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({
	warn: vi.fn(),
	envs: { REFRESH_SECRET_KEY: "" },
}));

vi.mock("env.js", () => ({ envs: hoisted.envs }));
vi.mock("api/lib/logger.js", () => ({ logger: { warn: hoisted.warn } }));

const strong = "a".repeat(32);
const otherStrong = "b".repeat(32);

function loadWith(accessSecret: string, refreshSecret: string) {
	vi.stubEnv("AUTH_SECRET_KEY", accessSecret);
	hoisted.envs.REFRESH_SECRET_KEY = refreshSecret;
	return import("./auth-tokens.js");
}

describe("auth-tokens at load", () => {
	beforeEach(() => {
		vi.resetModules();
		hoisted.warn.mockReset();
	});

	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("logs a warning for each weak secret and never logs the secret", async () => {
		vi.stubEnv("NODE_ENV", "test");
		await loadWith("short-secret", "short-secret");

		expect(hoisted.warn.mock.calls).toEqual([
			["AUTH_SECRET_KEY has fewer than 32 bytes"],
			["REFRESH_SECRET_KEY is equal to AUTH_SECRET_KEY"],
		]);
		expect(JSON.stringify(hoisted.warn.mock.calls)).not.toContain(
			"short-secret",
		);
	});

	it("stops in production with each reason and without the secret", async () => {
		vi.stubEnv("NODE_ENV", "production");

		const error = await loadWith("short-secret", "short-secret").then(
			() => null,
			(reason: unknown) => reason,
		);

		expect(error).toBeInstanceOf(Error);
		expect((error as Error).message).toBe(
			"Weak JWT secrets: AUTH_SECRET_KEY has fewer than 32 bytes; " +
				"REFRESH_SECRET_KEY is equal to AUTH_SECRET_KEY",
		);
		expect((error as Error).message).not.toContain("short-secret");
		expect(hoisted.warn).not.toHaveBeenCalled();
	});

	it.each([
		[
			"a short refresh secret",
			strong,
			"short",
			"REFRESH_SECRET_KEY has fewer than 32 bytes",
		],
		[
			"an empty refresh secret",
			strong,
			"",
			"REFRESH_SECRET_KEY is empty, so refresh tokens use AUTH_SECRET_KEY",
		],
		[
			"2 equal strong secrets",
			strong,
			strong,
			"REFRESH_SECRET_KEY is equal to AUTH_SECRET_KEY",
		],
		[
			"a short access secret",
			"a".repeat(31),
			otherStrong,
			"AUTH_SECRET_KEY has fewer than 32 bytes",
		],
	])("stops in production for %s", async (_case, access, refresh, reason) => {
		vi.stubEnv("NODE_ENV", "production");

		await expect(loadWith(access, refresh)).rejects.toMatchObject({
			message: `Weak JWT secrets: ${reason}`,
		});
	});

	it("starts in production with 2 different secrets of 32 bytes", async () => {
		vi.stubEnv("NODE_ENV", "production");

		const tokens = await loadWith(strong, otherStrong);

		expect(hoisted.warn).not.toHaveBeenCalled();
		const refreshToken = await tokens.createRefreshToken({ sub: "1" });
		expect(await tokens.verifyRefreshToken(refreshToken)).toMatchObject({
			sub: "1",
		});
	});
});
