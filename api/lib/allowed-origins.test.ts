import { describe, expect, it, vi } from "vitest";

import { allowedOrigins } from "api/lib/allowed-origins.js";

describe("allowedOrigins", () => {
	it("allows the public site and the admin", () => {
		expect(
			allowedOrigins(
				"https://site.example",
				"https://admin.example/reset-base/",
			),
		).toEqual(["https://site.example", "https://admin.example"]);
	});

	it("drops a trailing slash so the exact match of cors works", () => {
		expect(allowedOrigins("https://site.example/", undefined)).toEqual([
			"https://site.example",
		]);
	});

	it("keeps 1 entry when the 2 variables name the same origin", () => {
		expect(
			allowedOrigins("http://localhost:3000", "http://localhost:3000"),
		).toEqual(["http://localhost:3000"]);
	});

	it.each([["not a url"], ["*"], ["file:///etc/passwd"]])(
		"ignores the value %j and names the variable in a warning",
		(value) => {
			const warn = vi.fn();

			expect(
				allowedOrigins(value, "https://admin.example", warn),
			).toEqual(["https://admin.example"]);
			expect(warn).toHaveBeenCalledWith("FRONTEND_ORIGIN");
		},
	);

	it("does not warn about a variable that is not set", () => {
		const warn = vi.fn();

		allowedOrigins("", undefined, warn);

		expect(warn).not.toHaveBeenCalled();
	});

	it("falls back to the local site when nothing is valid", () => {
		expect(allowedOrigins(undefined, undefined)).toEqual([
			"http://localhost:3000",
		]);
	});
});
