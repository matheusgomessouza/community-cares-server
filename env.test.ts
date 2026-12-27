import { afterEach, describe, expect, it, vi } from "vitest";

// env.ts loads a .env file on import. The mock keeps every test on the values
// below.
vi.mock("dotenv", () => ({ config: vi.fn() }));

const BASE = {
	AUTH_SECRET_KEY: "test",
	DATABASE_URL: "postgresql://test:test@127.0.0.1:1/test",
	GITHUB_CLIENT_ID: "test",
	GITHUB_CLIENT_SECRET: "test",
	GOOGLE_CLIENT_ID: "test",
	GOOGLE_REDIRECT_URI: "http://localhost:8088/auth/google/callback",
	GOOGLE_SECRET: "test",
	REFRESH_SECRET_KEY: "test",
	FRONTEND_ORIGIN: "https://site.example",
	AWS_REGION: "sa-east-1",
	AWS_ACCESS_KEY_ID: "test",
	AWS_SECRET_ACCESS_KEY: "test",
	S3_BUCKET: "test",
	S3_PUBLIC_BASE_URL: "https://test.s3.sa-east-1.amazonaws.com",
	GITHUB_CLIENT_ID_WEB_PRD: "test",
	GITHUB_CLIENT_SECRET_WEB_PRD: "test",
	GITHUB_CLIENT_ID_WEB_DEV: "test",
	GITHUB_CLIENT_SECRET_WEB_DEV: "test",
};

async function loadEnv(values: Record<string, string>) {
	vi.resetModules();
	for (const [key, value] of Object.entries(values)) vi.stubEnv(key, value);
	return (await import("./env.js")).envs;
}

describe("envs", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("stops production without ADMIN_FRONTEND_URL", async () => {
		vi.stubEnv("ADMIN_FRONTEND_URL", undefined as unknown as string);

		await expect(
			loadEnv({ ...BASE, NODE_ENV: "production" }),
		).rejects.toThrow("ADMIN_FRONTEND_URL");
	});

	it("reads ADMIN_FRONTEND_URL in production", async () => {
		const envs = await loadEnv({
			...BASE,
			NODE_ENV: "production",
			ADMIN_FRONTEND_URL: "https://admin.example",
		});

		expect(envs.ADMIN_FRONTEND_URL).toBe("https://admin.example");
	});

	it("keeps the local default outside production", async () => {
		vi.stubEnv("ADMIN_FRONTEND_URL", undefined as unknown as string);

		const envs = await loadEnv({ ...BASE, NODE_ENV: "development" });

		expect(envs.ADMIN_FRONTEND_URL).toBe("http://localhost:3000");
	});

	it("refuses an SMTP_USER with only spaces", async () => {
		await expect(
			loadEnv({ ...BASE, NODE_ENV: "development", SMTP_USER: "   " }),
		).rejects.toThrow("SMTP_USER");
	});

	it("gives 45 questions a day to the app by default", async () => {
		vi.stubEnv("ASSISTANT_APP_DAILY_LIMIT", undefined as unknown as string);
		const local = { ...BASE, NODE_ENV: "development" };

		expect((await loadEnv(local)).ASSISTANT_APP_DAILY_LIMIT).toBe(45);
		expect(
			(await loadEnv({ ...local, ASSISTANT_APP_DAILY_LIMIT: "230" }))
				.ASSISTANT_APP_DAILY_LIMIT,
		).toBe(230);
	});

	it("refuses a paid OpenRouter model only when the assistant is on", async () => {
		const values = {
			...BASE,
			NODE_ENV: "development",
			ASSISTANT_OPENROUTER_MODELS: "a/free:free, b/paid",
		};

		await expect(
			loadEnv({ ...values, ASSISTANT_ENABLED: "true" }),
		).rejects.toThrow("ASSISTANT_OPENROUTER_MODELS");
		await expect(
			loadEnv({ ...values, ASSISTANT_ENABLED: "false" }),
		).resolves.toBeDefined();
	});
});
