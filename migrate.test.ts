import { afterEach, describe, expect, it, vi } from "vitest";

const order = vi.hoisted(() => [] as string[]);

vi.mock("./bootstrap.js", () => ({
	loadSecrets: vi.fn(async () => {
		order.push("secrets");
	}),
}));

vi.mock("node:child_process", () => ({
	spawnSync: vi.fn(() => {
		order.push("migrate");
		return { status: 0 };
	}),
}));

describe("migrate entry", () => {
	const originalEnv = { ...process.env };

	afterEach(() => {
		process.env = { ...originalEnv };
	});

	it("loads the secrets before prisma runs", async () => {
		process.env.NODE_ENV = "production";

		await import("./migrate.js");

		expect(order).toEqual(["secrets", "migrate"]);
	});

	it("runs the Prisma CLI with node and not with npx", async () => {
		const { spawnSync } = await import("node:child_process");

		const [command, args] = vi.mocked(spawnSync).mock.calls[0] as unknown as [
			string,
			string[],
		];

		expect(command).toBe(process.execPath);
		expect(args[0]).toMatch(/[\\/]prisma[\\/]build[\\/]index\.js$/);
		expect(args.slice(1)).toEqual(["migrate", "deploy"]);
	});
});
