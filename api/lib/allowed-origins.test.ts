import type { CorsOptions, CorsRequest } from "cors";
import { describe, expect, it, vi } from "vitest";

import { corsOptions } from "api/lib/allowed-origins.js";

function optionsFor(
	delegate: ReturnType<typeof corsOptions>,
	origin: string | undefined,
): CorsOptions {
	let result: CorsOptions | undefined;
	const req = { headers: origin ? { origin } : {} } as CorsRequest;
	delegate(req, (_error, options) => {
		result = options;
	});
	return result as CorsOptions;
}

describe("corsOptions", () => {
	it("allows the public site and the admin, without a path", () => {
		const delegate = corsOptions(
			"https://site.example/",
			"https://admin.example/reset-base/",
		);

		expect(optionsFor(delegate, undefined).origin).toEqual([
			"https://site.example",
			"https://admin.example",
		]);
	});

	it("gives credentials only to the public site", () => {
		const delegate = corsOptions(
			"https://site.example",
			"https://admin.example",
		);

		expect(optionsFor(delegate, "https://site.example").credentials).toBe(
			true,
		);
		expect(optionsFor(delegate, "https://admin.example").credentials).toBe(
			false,
		);
		expect(optionsFor(delegate, "https://evil.example").credentials).toBe(
			false,
		);
	});

	it("gives credentials when the site and the admin share 1 origin", () => {
		const delegate = corsOptions(
			"http://localhost:3000",
			"http://localhost:3000",
		);

		expect(optionsFor(delegate, "http://localhost:3000")).toEqual({
			origin: ["http://localhost:3000"],
			credentials: true,
		});
	});

	it.each([["not a url"], ["*"], ["file:///etc/passwd"]])(
		"ignores the value %j and names the variable in a warning",
		(value) => {
			const warn = vi.fn();

			const delegate = corsOptions(value, "https://admin.example", warn);

			expect(optionsFor(delegate, undefined).origin).toEqual([
				"https://admin.example",
			]);
			expect(warn).toHaveBeenCalledWith("FRONTEND_ORIGIN");
		},
	);

	it("does not warn about a variable that is not set", () => {
		const warn = vi.fn();

		corsOptions("", undefined, warn);

		expect(warn).not.toHaveBeenCalled();
	});

	it("allows no origin when no value is valid", () => {
		const delegate = corsOptions(undefined, undefined);

		expect(optionsFor(delegate, "http://localhost:3000")).toEqual({
			origin: [],
			credentials: false,
		});
	});
});
