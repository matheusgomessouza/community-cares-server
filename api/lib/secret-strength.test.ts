import { describe, expect, it } from "vitest";
import { MIN_SECRET_BYTES, secretWarnings } from "./secret-strength.js";

const strong = "a".repeat(MIN_SECRET_BYTES);
const otherStrong = "b".repeat(MIN_SECRET_BYTES);

describe("secretWarnings", () => {
	it("accepts 2 different secrets of 32 bytes", () => {
		expect(secretWarnings(strong, otherStrong)).toEqual([]);
	});

	it("warns about an access secret of 31 bytes", () => {
		expect(secretWarnings("a".repeat(31), otherStrong)).toEqual([
			"AUTH_SECRET_KEY has fewer than 32 bytes",
		]);
	});

	it("counts bytes, not characters", () => {
		expect(secretWarnings("é".repeat(16), otherStrong)).toEqual([]);
	});

	it("warns about an empty refresh secret", () => {
		expect(secretWarnings(strong, "")).toEqual([
			"REFRESH_SECRET_KEY is empty, so refresh tokens use AUTH_SECRET_KEY",
		]);
	});

	it("warns about a refresh secret equal to the access secret", () => {
		expect(secretWarnings(strong, strong)).toEqual([
			"REFRESH_SECRET_KEY is equal to AUTH_SECRET_KEY",
		]);
	});

	it("warns about a short refresh secret", () => {
		expect(secretWarnings(strong, "short")).toEqual([
			"REFRESH_SECRET_KEY has fewer than 32 bytes",
		]);
	});

	it("never puts the secret in a warning", () => {
		const secret = "s3cr3t-value";
		expect(secretWarnings(secret, secret).join(" ")).not.toContain(secret);
	});
});
