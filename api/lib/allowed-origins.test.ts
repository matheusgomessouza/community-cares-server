import { describe, expect, it } from "vitest";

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

	it.each([["not a url"], ["file:///etc/passwd"], [""]])(
		"ignores the value %j",
		(value) => {
			expect(allowedOrigins(value, "https://admin.example")).toEqual([
				"https://admin.example",
			]);
		},
	);

	it("falls back to the local site when nothing is valid", () => {
		expect(allowedOrigins(undefined, undefined)).toEqual([
			"http://localhost:3000",
		]);
	});
});
