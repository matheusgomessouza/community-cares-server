import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("package.json scripts", () => {
	// The Render build keeps node_modules in its cache. With an unchanged
	// lockfile, npm install does not regenerate the Prisma client, and a new
	// model is missing at run time. On 2026-12-13 the password reset answered
	// 500 for this reason.
	it("regenerates the Prisma client after every install", () => {
		const pkg = JSON.parse(
			readFileSync(new URL("../package.json", import.meta.url), "utf8"),
		);

		expect(pkg.scripts.postinstall).toBe("prisma generate");
	});

	// npm runs scripts with sh, which has no globstar: an unquoted api/**/*.ts
	// became api/*/*.ts and skipped api/index.ts and api/services/admin-users.
	it("gives the api glob to ESLint without expansion by the shell", () => {
		const pkg = JSON.parse(
			readFileSync(new URL("../package.json", import.meta.url), "utf8"),
		);

		expect(pkg.scripts.lint).toMatch(/(["'])api\/\*\*\/\*\.ts\1/);
	});
});
