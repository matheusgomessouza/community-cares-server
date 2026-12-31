import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({
	fetch: vi.fn(),
	logged: [] as string[],
}));

vi.mock("node-fetch", () => ({ default: hoisted.fetch }));

// The real logger is silent in tests. This one writes every line to a list.
vi.mock("api/lib/logger.js", async (importOriginal) => {
	const { loggerOptions } =
		await importOriginal<typeof import("api/lib/logger.js")>();
	const { default: pino } = await import("pino");
	return {
		loggerOptions,
		logger: pino(
			{ ...loggerOptions, level: "trace" },
			{ write: (line: string) => hoisted.logged.push(line) },
		),
	};
});

vi.mock("env.js", () => ({
	envs: {
		GITHUB_CLIENT_ID: " mobile-client-id ",
		GITHUB_CLIENT_SECRET: " mobile-client-secret ",
		GITHUB_CLIENT_ID_WEB_DEV: " web-dev-client-id ",
		GITHUB_CLIENT_SECRET_WEB_DEV: " web-dev-client-secret ",
		GITHUB_CLIENT_ID_WEB_PRD: " prd-client-id ",
		GITHUB_CLIENT_SECRET_WEB_PRD: " prd-client-secret ",
	},
}));

import { exchangeCodeGithub } from "./github.js";

function sentParams() {
	const [, options] = hoisted.fetch.mock.calls.at(-1) as [
		string,
		{ body: string },
	];
	return new URLSearchParams(options.body);
}

function reply(status: number, body: unknown, statusText = "") {
	hoisted.fetch.mockResolvedValue({
		status,
		statusText,
		text: async () =>
			typeof body === "string" ? body : JSON.stringify(body),
	});
}

describe("exchangeCodeGithub", () => {
	const originalNodeEnv = process.env.NODE_ENV;

	beforeEach(() => {
		hoisted.fetch.mockReset();
		hoisted.logged.length = 0;
	});

	afterEach(() => {
		process.env.NODE_ENV = originalNodeEnv;
	});

	it("uses the web production app and trims the pasted values", async () => {
		process.env.NODE_ENV = "production";
		reply(200, { access_token: "token" });

		await exchangeCodeGithub("code", "", "web");

		const params = sentParams();
		expect(params.get("client_id")).toBe("prd-client-id");
		expect(params.get("client_secret")).toBe("prd-client-secret");
	});

	it("uses the web development app outside production", async () => {
		process.env.NODE_ENV = "test";
		reply(200, { access_token: "token" });

		await exchangeCodeGithub("code", "", "web");

		const params = sentParams();
		expect(params.get("client_id")).toBe("web-dev-client-id");
		expect(params.get("client_secret")).toBe("web-dev-client-secret");
	});

	it("uses the mobile app when env is not web", async () => {
		process.env.NODE_ENV = "production";
		reply(200, { access_token: "token" });

		await exchangeCodeGithub("code", "", "mobile");

		expect(sentParams().get("client_id")).toBe("mobile-client-id");
	});

	it("names the client id prefix when GitHub returns 404", async () => {
		process.env.NODE_ENV = "production";
		reply(404, { error: "Not Found" }, "Not Found");

		await expect(exchangeCodeGithub("code", "", "web")).rejects.toThrow(
			/client_id prd-cl\.\.\. \(13 chars\)/,
		);
	});

	it("returns the body when GitHub accepts the code", async () => {
		process.env.NODE_ENV = "production";
		reply(200, { access_token: "token-123" });

		await expect(exchangeCodeGithub("code", "", "web")).resolves.toEqual({
			access_token: "token-123",
		});
	});

	// The answer can hold a token or the user id. The error message goes to
	// the log twice (here and in the sign-in), so neither keeps the answer.
	it("keeps the token answer out of the error and the log", async () => {
		reply(
			400,
			{
				error: "bad_verification_code",
				error_description: "Code of user ID 4242424 is wrong",
				access_token: "gho_SECRET_TOKEN_123",
			},
			"Bad Request",
		);

		const error = await exchangeCodeGithub("code", "", "mobile").catch(
			(e: Error) => e,
		);

		const text = `${String(error)}\n${hoisted.logged.join("\n")}`;
		expect(text).not.toMatch(/4242424|gho_SECRET/);
		expect(JSON.parse(hoisted.logged[0])).toMatchObject({
			status: 400,
			code: "bad_verification_code",
		});
	});

	// The message of a JSON.parse error quotes the first 10 characters.
	it("logs only the size of a token answer that is not JSON", async () => {
		reply(200, "gho_SECRET_TOKEN_123 is not JSON");

		await expect(
			exchangeCodeGithub("code", "", "mobile"),
		).resolves.toBeNull();

		expect(hoisted.logged.join("\n")).not.toContain("gho_SECRET");
		expect(JSON.parse(hoisted.logged[0])).toMatchObject({ length: 32 });
	});
});
