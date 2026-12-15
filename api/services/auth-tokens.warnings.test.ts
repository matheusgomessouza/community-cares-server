import { describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({ warn: vi.fn() }));

vi.mock("env.js", () => ({ envs: { REFRESH_SECRET_KEY: "short-secret" } }));
vi.mock("api/lib/logger.js", () => ({ logger: { warn: hoisted.warn } }));

describe("auth-tokens at load", () => {
	it("logs a warning for each weak secret and never logs the secret", async () => {
		process.env.AUTH_SECRET_KEY = "short-secret";
		await import("./auth-tokens.js");

		expect(hoisted.warn.mock.calls).toEqual([
			["AUTH_SECRET_KEY has fewer than 32 bytes"],
			["REFRESH_SECRET_KEY is equal to AUTH_SECRET_KEY"],
		]);
		expect(JSON.stringify(hoisted.warn.mock.calls)).not.toContain(
			"short-secret",
		);
	});
});
