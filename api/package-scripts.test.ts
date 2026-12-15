import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("package.json scripts", () => {
	// The Render build keeps node_modules in its cache. With an unchanged
	// lockfile, npm install does not regenerate the Prisma client, and a new
	// model is missing at run time. On 2026-12-13 the password reset answered
	// 500 for this reason.
	it("regenerates the Prisma client and the bundle after every install", () => {
		const pkg = JSON.parse(
			readFileSync(new URL("../package.json", import.meta.url), "utf8"),
		);

		expect(pkg.scripts.postinstall).toBe(
			"prisma generate && npm run build",
		);
	});

	// The free Render instance sleeps and boots on a user request. tsx
	// compiled every file on each boot, and the site gives up on the API
	// after 15 s, so the GitHub login failed until a later attempt.
	it("boots from the bundle that the install builds", () => {
		const pkg = JSON.parse(
			readFileSync(new URL("../package.json", import.meta.url), "utf8"),
		);

		expect(pkg.scripts.start).toBe("node dist/server.js");
		expect(pkg.scripts.migrate).toBe("node dist/migrate.js");
		expect(pkg.scripts.build).toMatch(
			/^esbuild server\.ts migrate\.ts --bundle /,
		);
		expect(pkg.scripts.build).toContain("--packages=external");
		expect(pkg.scripts.build).toContain("--outdir=dist");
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
