import express from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => {
	const table = () => ({ deleteMany: vi.fn(async () => ({ count: 1 })) });
	const tx = {
		$executeRaw: vi.fn(async () => 1),
		assistantUsage: table(),
		assistantDailyTotal: table(),
	};
	return {
		tx,
		transaction: vi.fn(),
		logger: {
			info: vi.fn(),
			warn: vi.fn(),
			error: vi.fn(),
		},
	};
});

vi.mock("env.js", () => ({
	envs: {
		FRONTEND_ORIGIN: "http://localhost:3000",
		ADMIN_FRONTEND_URL: "http://localhost:3001",
		AWS_REGION: "sa-east-1",
		AWS_ACCESS_KEY_ID: "test-key-id",
		AWS_SECRET_ACCESS_KEY: "test-secret",
		S3_BUCKET: "test-bucket",
		S3_PUBLIC_BASE_URL: "https://test-bucket.s3.sa-east-1.amazonaws.com",
	},
}));

vi.mock("@prisma/client", () => ({
	PrismaClient: class {
		$transaction = hoisted.transaction;
	},
}));

vi.mock("api/lib/logger.js", () => ({ logger: hoisted.logger }));
vi.mock("pino-http", () => ({ default: () => vi.fn() }));

// The dummy secrets of this test log their own warning.
function modelWarnings() {
	return hoisted.logger.warn.mock.calls.filter(([, message]) =>
		String(message).includes("ASSISTANT_OPENROUTER_MODELS"),
	);
}

describe("server boot", () => {
	let listen: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		vi.resetModules();
		vi.clearAllMocks();
		vi.stubEnv("NODE_ENV", "development");
		vi.stubEnv("AUTH_SECRET_KEY", "a".repeat(40));
		vi.stubEnv("REFRESH_SECRET_KEY", "b".repeat(40));
		vi.stubEnv("SMTP_HOST", undefined as unknown as string);
		vi.stubEnv("ASSISTANT_OPENROUTER_MODELS", "a:free,b:free,c:free");
		// express() copies the methods of express.application into each app.
		listen = vi
			.spyOn(express.application, "listen")
			.mockReturnValue(undefined as never);
		hoisted.transaction.mockImplementation(
			async (run: (tx: typeof hoisted.tx) => Promise<unknown>) =>
				run(hoisted.tx),
		);
	});

	afterEach(() => {
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
	});

	it("deletes the assistant counts of the days before today", async () => {
		await import("./index.js");

		const today = new Date(new Date().setUTCHours(0, 0, 0, 0));
		await vi.waitFor(() => {
			for (const table of [
				hoisted.tx.assistantUsage,
				hoisted.tx.assistantDailyTotal,
			]) {
				expect(table.deleteMany).toHaveBeenCalledExactlyOnceWith({
					where: { day: { lt: today } },
				});
			}
		});
		expect(modelWarnings()).toEqual([]);
	});

	it("opens the port while the database does not answer", async () => {
		hoisted.transaction.mockReturnValue(new Promise(() => undefined));

		await import("./index.js");

		expect(hoisted.transaction).toHaveBeenCalledTimes(1);
		expect(listen).toHaveBeenCalledTimes(1);
	});

	it("logs 1 line without the error text when the cleanup fails", async () => {
		hoisted.transaction.mockRejectedValue(
			Object.assign(new Error("user-secret-id"), { code: "P1001" }),
		);

		await import("./index.js");

		await vi.waitFor(() =>
			expect(hoisted.logger.error).toHaveBeenCalledExactlyOnceWith(
				{ db: { name: "Error", code: "P1001" } },
				"Assistant usage cleanup failed",
			),
		);
	});

	it("warns about the OpenRouter models that it does not use", async () => {
		vi.stubEnv(
			"ASSISTANT_OPENROUTER_MODELS",
			"a:free,b:free,c:free,d:free",
		);

		await import("./index.js");

		expect(modelWarnings()).toEqual([
			[
				{ configured: 4, used: 3 },
				"ASSISTANT_OPENROUTER_MODELS is too long; the server uses the first models only",
			],
		]);
	});
});
