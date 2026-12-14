import express, { type Express } from "express";
import request from "supertest";
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";

import { generateResetToken, hashResetToken } from "api/lib/reset-token.js";
import { sendPasswordResetEmail, setMailTransport } from "api/lib/mailer.js";
import { logger } from "api/lib/logger.js";
import { createRateLimiter } from "api/lib/rate-limit.js";
import { RefreshTokensRepository } from "api/repositories/refresh-tokens-repository.js";

const hoisted = vi.hoisted(() => {
	const tx = {
		adminPasswordResetToken: {
			findFirst: vi.fn(),
			updateMany: vi.fn(),
		},
		adminUser: {
			update: vi.fn(),
		},
	};

	const client = {
		adminUser: {
			create: vi.fn(),
			findMany: vi.fn(),
			findUnique: vi.fn(),
			update: vi.fn(),
		},
		adminPasswordResetToken: {
			create: vi.fn(),
			findFirst: vi.fn(),
			deleteMany: vi.fn(),
		},
		locations: {
			findMany: vi.fn(),
			create: vi.fn(),
			update: vi.fn(),
		},
		pendingLocations: {
			findMany: vi.fn(),
			create: vi.fn(),
			delete: vi.fn(),
		},
		$transaction: vi.fn(
			async (callback: (transaction: typeof tx) => Promise<unknown>) =>
				callback(tx),
		),
	};

	return {
		tx,
		client,
		argon2Verify: vi.fn(),
		argon2Hash: vi.fn(),
		createTransport: vi.fn(),
	};
});

vi.mock("env.js", () => ({
	envs: {
		AUTH_SECRET_KEY: "test-secret",
		DATABASE_URL: "postgres://test:test@localhost:5432/test",
		GITHUB_CLIENT_ID: "test-client-id",
		GITHUB_CLIENT_SECRET: "test-client-secret",
		GITHUB_CLIENT_ID_WEB_DEV: "test-web-dev-id",
		GITHUB_CLIENT_SECRET_WEB_DEV: "test-web-dev-secret",
		GOOGLE_CLIENT_ID: "test-google-id",
		GOOGLE_REDIRECT_URI: "http://localhost:3000",
		GOOGLE_SECRET: "test-google-secret",
		REFRESH_SECRET_KEY: "test-refresh-secret",
		FRONTEND_ORIGIN: "http://localhost:3000",
		ADMIN_FRONTEND_URL: "http://localhost:3000",
		PASSWORD_RESET_TOKEN_TTL_MINUTES: 30,
	},
}));

vi.mock("@prisma/client", () => ({
	PrismaClient: class {
		adminUser = hoisted.client.adminUser;
		adminPasswordResetToken = hoisted.client.adminPasswordResetToken;
		locations = hoisted.client.locations;
		pendingLocations = hoisted.client.pendingLocations;
		$transaction = hoisted.client.$transaction;
	},
}));

vi.mock("argon2", () => ({
	default: {
		verify: hoisted.argon2Verify,
		hash: hoisted.argon2Hash,
	},
}));

vi.mock("nodemailer", () => ({
	default: {
		createTransport: hoisted.createTransport,
	},
}));

import { AdminPasswordResetTokensRepository } from "api/repositories/admin-password-reset-tokens-repository.js";
import { createNodemailerTransport } from "api/lib/nodemailer-transport.js";

// pino-http logs a 5xx with the req and res objects, which point at each
// other, so a plain JSON.stringify of the spy calls throws.
function logText(calls: unknown[][]) {
	const seen = new WeakSet<object>();
	return JSON.stringify(calls, (_key, value: unknown) => {
		if (typeof value === "object" && value !== null) {
			if (seen.has(value)) return undefined;
			seen.add(value);
		}
		return value;
	});
}

let app: Express;

beforeAll(async () => {
	process.env.AUTH_SECRET_KEY = "test-secret";
	const module = await import("./index.js");
	app = module.app;
});

describe("mailer", () => {
	afterEach(() => {
		setMailTransport(null);
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
	});

	it("logs the reset link when no transport is configured in development", async () => {
		vi.stubEnv("NODE_ENV", "development");
		const info = vi.spyOn(logger, "info").mockImplementation(() => {});

		await sendPasswordResetEmail(
			"admin@example.com",
			"http://localhost:3000/reset-password?token=abc",
		);

		expect(info).toHaveBeenCalledWith(
			expect.objectContaining({
				resetUrl:
					"http://localhost:3000/reset-password?token=[REDACTED]",
			}),
			"[password-reset] dev link generated",
		);
	});

	it("redacts a token after # in the development log", async () => {
		vi.stubEnv("NODE_ENV", "development");
		const info = vi.spyOn(logger, "info").mockImplementation(() => {});

		await sendPasswordResetEmail(
			"admin@example.com",
			"http://localhost:3000/reset-password#token=abc",
		);

		expect(info).toHaveBeenCalledWith(
			expect.objectContaining({
				resetUrl:
					"http://localhost:3000/reset-password#token=[REDACTED]",
			}),
			"[password-reset] dev link generated",
		);
		expect(JSON.stringify(info.mock.calls)).not.toContain("abc");
		expect(JSON.stringify(info.mock.calls)).not.toContain(
			"admin@example.com",
		);
		expect(info).toHaveBeenCalledWith(
			expect.objectContaining({ to: "a***@example.com" }),
			"[password-reset] dev link generated",
		);
	});

	it("throws when no transport is configured in production", async () => {
		vi.stubEnv("NODE_ENV", "production");

		await expect(
			sendPasswordResetEmail(
				"admin@example.com",
				"http://localhost:3000/reset-password?token=abc",
			),
		).rejects.toThrow("No mail transport configured");
	});

	it("uses the configured transport", async () => {
		const send = vi.fn().mockResolvedValue(undefined);
		setMailTransport(send);

		await sendPasswordResetEmail(
			"admin@example.com",
			"http://localhost:3000/reset-password?token=abc",
		);

		expect(send).toHaveBeenCalledWith(
			expect.objectContaining({ to: "admin@example.com" }),
		);
	});
});

describe("nodemailer transport", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		hoisted.createTransport.mockReturnValue({
			sendMail: vi.fn().mockResolvedValue({ messageId: "test" }),
		});
	});

	it("returns null when no SMTP setting is present", () => {
		expect(createNodemailerTransport({})).toBeNull();
		expect(hoisted.createTransport).not.toHaveBeenCalled();
	});

	it("rejects a partial configuration", () => {
		expect(() =>
			createNodemailerTransport({ host: "smtp.example.com" }),
		).toThrow("SMTP_FROM is required");
		expect(() => createNodemailerTransport({ user: "user" })).toThrow(
			"SMTP_HOST is required",
		);
		expect(() =>
			createNodemailerTransport({
				host: "smtp.example.com",
				from: "no-reply@example.com",
				user: "user",
			}),
		).toThrow("SMTP_USER and SMTP_PASS must be set together");
	});

	it("sends the mail through SMTP with STARTTLS on port 587", async () => {
		const sendMail = vi.fn().mockResolvedValue({ messageId: "test" });
		hoisted.createTransport.mockReturnValue({ sendMail });

		const transport = createNodemailerTransport({
			host: "smtp.example.com",
			port: 587,
			user: "user",
			pass: "pass",
			from: "no-reply@example.com",
		});

		await transport?.({
			to: "admin@example.com",
			subject: "Subject",
			text: "Text",
			html: "<p>Text</p>",
		});

		expect(hoisted.createTransport).toHaveBeenCalledWith({
			host: "smtp.example.com",
			port: 587,
			secure: false,
			requireTLS: true,
			auth: { user: "user", pass: "pass" },
		});
		expect(sendMail).toHaveBeenCalledWith({
			from: "no-reply@example.com",
			to: "admin@example.com",
			subject: "Subject",
			text: "Text",
			html: "<p>Text</p>",
		});
	});

	it("uses implicit TLS on port 465 and no auth when credentials are absent", () => {
		createNodemailerTransport({
			host: "smtp.example.com",
			port: 465,
			from: "no-reply@example.com",
		});

		expect(hoisted.createTransport).toHaveBeenCalledWith({
			host: "smtp.example.com",
			port: 465,
			secure: true,
			requireTLS: false,
			auth: undefined,
		});
	});
});

describe("rate limiter", () => {
	it("returns 429 after the configured limit", async () => {
		const limitedApp = express();
		limitedApp.post(
			"/limited",
			createRateLimiter({ windowMs: 60_000, limit: 2 }),
			(_req, res) => {
				res.sendStatus(200);
			},
		);

		expect((await request(limitedApp).post("/limited")).status).toBe(200);
		expect((await request(limitedApp).post("/limited")).status).toBe(200);
		expect((await request(limitedApp).post("/limited")).status).toBe(429);
	});
});

describe("reset token", () => {
	it("generates a 256-bit token and stores only its SHA-256 hash", () => {
		const { raw, hash } = generateResetToken();

		expect(raw).toHaveLength(43);
		expect(hash).toHaveLength(64);
		expect(hash).not.toBe(raw);
		expect(hashResetToken(raw)).toBe(hash);
	});
});

describe("AdminPasswordResetTokensRepository", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("does not update a password when the token is not valid", async () => {
		hoisted.tx.adminPasswordResetToken.findFirst.mockResolvedValue(null);

		const repository = new AdminPasswordResetTokensRepository();
		const result = await repository.consumeAndUpdatePassword({
			tokenHash: "hash",
			hashedPassword: "argon2-hash",
			now: new Date("2026-11-05T12:00:00.000Z"),
		});

		expect(result).toBeNull();
		expect(hoisted.tx.adminUser.update).not.toHaveBeenCalled();
	});

	it("updates the password and invalidates the other tokens", async () => {
		const now = new Date("2026-11-05T12:00:00.000Z");
		hoisted.tx.adminUser.update.mockResolvedValue({ username: "alice" });
		hoisted.tx.adminPasswordResetToken.findFirst.mockResolvedValue({
			id: "token-1",
			adminUserId: 7,
		});
		hoisted.tx.adminPasswordResetToken.updateMany
			.mockResolvedValueOnce({ count: 1 })
			.mockResolvedValueOnce({ count: 0 });

		const repository = new AdminPasswordResetTokensRepository();
		const result = await repository.consumeAndUpdatePassword({
			tokenHash: "hash",
			hashedPassword: "argon2-hash",
			now,
		});

		expect(result).toEqual({ adminUserId: 7, username: "alice" });
		expect(hoisted.tx.adminUser.update).toHaveBeenCalledWith({
			where: { id: 7 },
			data: { password: "argon2-hash", passwordChangedAt: now },
			select: { username: true },
		});
		expect(
			hoisted.tx.adminPasswordResetToken.updateMany,
		).toHaveBeenLastCalledWith({
			where: { adminUserId: 7, usedAt: null },
			data: { usedAt: now },
		});
	});

	it("does not update a password when another request consumed the token first", async () => {
		hoisted.tx.adminPasswordResetToken.findFirst.mockResolvedValue({
			id: "token-1",
			adminUserId: 7,
		});
		hoisted.tx.adminPasswordResetToken.updateMany.mockResolvedValueOnce({
			count: 0,
		});

		const repository = new AdminPasswordResetTokensRepository();
		const result = await repository.consumeAndUpdatePassword({
			tokenHash: "hash",
			hashedPassword: "argon2-hash",
			now: new Date("2026-11-05T12:00:00.000Z"),
		});

		expect(result).toBeNull();
		expect(hoisted.tx.adminUser.update).not.toHaveBeenCalled();
	});
});

describe("/admin-users/password-reset/validate", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("returns 200 for a valid token", async () => {
		const expiresAt = new Date("2026-11-05T12:30:00.000Z");
		hoisted.client.adminPasswordResetToken.findFirst.mockResolvedValue({
			expiresAt,
		});

		const response = await request(app)
			.post("/admin-users/password-reset/validate")
			.send({ token: "raw-token" });

		expect(response.status).toBe(200);
		expect(response.body).toEqual({
			valid: true,
			expiresAt: expiresAt.toISOString(),
		});
		expect(
			hoisted.client.adminPasswordResetToken.findFirst,
		).toHaveBeenCalledWith({
			where: {
				tokenHash: hashResetToken("raw-token"),
				usedAt: null,
				expiresAt: { gt: expect.any(Date) },
			},
		});
	});

	it("checks a token that the body of a POST carries", async () => {
		const expiresAt = new Date("2026-11-05T12:30:00.000Z");
		hoisted.client.adminPasswordResetToken.findFirst.mockResolvedValue({
			expiresAt,
		});

		const response = await request(app)
			.post("/admin-users/password-reset/validate")
			.send({ token: "raw-token" });

		expect(response.status).toBe(200);
		expect(response.body).toEqual({
			valid: true,
			expiresAt: expiresAt.toISOString(),
		});
		expect(
			hoisted.client.adminPasswordResetToken.findFirst,
		).toHaveBeenCalledWith({
			where: {
				tokenHash: hashResetToken("raw-token"),
				usedAt: null,
				expiresAt: { gt: expect.any(Date) },
			},
		});
	});

	it.each([
		["no token", {}],
		["a token that is not a string", { token: ["raw-token"] }],
	])("answers 400 to a POST with %s", async (_name, body) => {
		const response = await request(app)
			.post("/admin-users/password-reset/validate")
			.send(body);

		expect(response.status).toBe(400);
		expect(
			hoisted.client.adminPasswordResetToken.findFirst,
		).not.toHaveBeenCalled();
	});

	it("ignores a token in the query of a POST", async () => {
		const response = await request(app)
			.post("/admin-users/password-reset/validate?token=raw-token")
			.send({});

		expect(response.status).toBe(400);
		expect(
			hoisted.client.adminPasswordResetToken.findFirst,
		).not.toHaveBeenCalled();
	});

	it("returns 400 for an expired, used, or unknown token", async () => {
		hoisted.client.adminPasswordResetToken.findFirst.mockResolvedValue(
			null,
		);

		const response = await request(app)
			.post("/admin-users/password-reset/validate")
			.send({ token: "raw-token" });

		expect(response.status).toBe(400);
		expect(response.body).toEqual({
			message: "Invalid or expired reset link.",
		});
	});

	it("logs only the class and code of a database error", async () => {
		hoisted.client.adminPasswordResetToken.findFirst.mockRejectedValue(
			Object.assign(
				new Error("Can't reach database server at db.internal:5432"),
				{ name: "PrismaClientInitializationError", errorCode: "P1001" },
			),
		);
		const error = vi.spyOn(logger, "error").mockImplementation(() => {});

		const response = await request(app)
			.post("/admin-users/password-reset/validate")
			.send({ token: "raw-token" });

		expect(response.status).toBe(500);
		expect(response.body).toEqual({
			message: "Error: Unable to check the reset link.",
		});
		expect(error).toHaveBeenCalledWith(
			{
				error: {
					name: "PrismaClientInitializationError",
					code: "P1001",
				},
			},
			"[password-reset] validation failed",
		);
		expect(logText(error.mock.calls)).not.toContain("db.internal");
	});

	it("answers 404 to a GET with the token in the query", async () => {
		const response = await request(app).get(
			"/admin-users/password-reset/validate?token=raw-token",
		);

		expect(response.status).toBe(404);
		expect(
			hoisted.client.adminPasswordResetToken.findFirst,
		).not.toHaveBeenCalled();
	});
});

describe("POST /admin-users/password-reset/confirm", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		hoisted.argon2Hash.mockResolvedValue("new-argon2-hash");
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("updates the password, consumes the token, and revokes sessions", async () => {
		hoisted.client.adminPasswordResetToken.findFirst.mockResolvedValue({
			id: "token-1",
			adminUserId: 7,
		});
		hoisted.client.adminUser.findUnique.mockRejectedValue(
			new Error("a second read after the commit must not happen"),
		);
		hoisted.tx.adminPasswordResetToken.findFirst.mockResolvedValue({
			id: "token-1",
			adminUserId: 7,
		});
		hoisted.tx.adminPasswordResetToken.updateMany
			.mockResolvedValueOnce({ count: 1 })
			.mockResolvedValueOnce({ count: 0 });
		hoisted.tx.adminUser.update.mockResolvedValue({ username: "alice" });
		const revoke = vi
			.spyOn(RefreshTokensRepository.prototype, "revokeAllForUser")
			.mockResolvedValue(undefined);

		const response = await request(app)
			.post("/admin-users/password-reset/confirm")
			.send({ token: "raw-token", password: "new-password" });

		expect(response.status).toBe(200);
		expect(response.body).toEqual({
			message: "Password updated. Sign in with your new password.",
		});
		expect(hoisted.argon2Hash).toHaveBeenCalledWith("new-password");
		expect(revoke).toHaveBeenCalledWith("alice");
		expect(hoisted.tx.adminUser.update).toHaveBeenCalledWith({
			where: { id: 7 },
			data: {
				password: "new-argon2-hash",
				passwordChangedAt: expect.any(Date),
			},
			select: { username: true },
		});
		expect(hoisted.client.adminUser.findUnique).not.toHaveBeenCalled();
		expect(response.headers["cache-control"]).toBe("no-store");
		expect(
			hoisted.tx.adminPasswordResetToken.findFirst,
		).toHaveBeenCalledWith({
			where: {
				tokenHash: hashResetToken("raw-token"),
				usedAt: null,
				expiresAt: { gt: expect.any(Date) },
			},
		});
	});

	it("returns 400 for a reused or expired token without hashing", async () => {
		hoisted.client.adminPasswordResetToken.findFirst.mockResolvedValue(
			null,
		);

		const response = await request(app)
			.post("/admin-users/password-reset/confirm")
			.send({ token: "raw-token", password: "new-password" });

		expect(response.status).toBe(400);
		expect(response.body).toEqual({
			message: "Invalid or expired reset link.",
		});
		expect(hoisted.argon2Hash).not.toHaveBeenCalled();
		expect(hoisted.tx.adminUser.update).not.toHaveBeenCalled();
	});

	it("returns 400 when another request consumes the token first", async () => {
		hoisted.client.adminPasswordResetToken.findFirst.mockResolvedValue({
			id: "token-1",
			adminUserId: 7,
		});
		hoisted.tx.adminPasswordResetToken.findFirst.mockResolvedValue({
			id: "token-1",
			adminUserId: 7,
		});
		hoisted.tx.adminPasswordResetToken.updateMany.mockResolvedValueOnce({
			count: 0,
		});

		const response = await request(app)
			.post("/admin-users/password-reset/confirm")
			.send({ token: "raw-token", password: "new-password" });

		expect(response.status).toBe(400);
		expect(hoisted.tx.adminUser.update).not.toHaveBeenCalled();
	});

	it("answers 400 with the link message when the token is missing", async () => {
		const response = await request(app)
			.post("/admin-users/password-reset/confirm")
			.send({ password: "new-password" });

		expect(response.status).toBe(400);
		expect(response.body).toEqual({
			message: "Invalid or expired reset link.",
		});
	});

	it("answers 500 and keeps the link valid when the database fails", async () => {
		hoisted.client.adminPasswordResetToken.findFirst.mockRejectedValue(
			Object.assign(
				new Error("Can't reach database server at db.internal"),
				{
					name: "PrismaClientInitializationError",
					errorCode: "P1001",
				},
			),
		);
		const error = vi.spyOn(logger, "error").mockImplementation(() => {});

		const response = await request(app)
			.post("/admin-users/password-reset/confirm")
			.send({ token: "raw-token", password: "new-password" });

		expect(response.status).toBe(500);
		expect(response.body).toEqual({
			message: "Error: Unable to update the password.",
		});
		expect(logText(error.mock.calls)).not.toContain("db.internal");
	});

	it("returns 400 for a short password without touching the database", async () => {
		const response = await request(app)
			.post("/admin-users/password-reset/confirm")
			.send({ token: "raw-token", password: "short" });

		expect(response.status).toBe(400);
		expect(response.body).toEqual({
			message: "Error: The password must have 8 to 128 characters.",
		});
		expect(
			hoisted.client.adminPasswordResetToken.findFirst,
		).not.toHaveBeenCalled();
		expect(hoisted.argon2Hash).not.toHaveBeenCalled();
	});
});

describe("POST /admin-users/password-reset/request", () => {
	const genericMessage =
		"If an account exists for this email, a reset link has been sent.";

	beforeEach(() => {
		vi.clearAllMocks();
		setMailTransport(null);
		hoisted.client.adminPasswordResetToken.create.mockResolvedValue({});
		hoisted.client.adminPasswordResetToken.deleteMany.mockResolvedValue({
			count: 0,
		});
	});

	afterEach(() => {
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
	});

	it("answers 202 before the database lookup ends", async () => {
		let finishLookup: (rows: unknown[]) => void = () => {};
		hoisted.client.adminUser.findMany.mockReturnValue(
			new Promise((resolve) => {
				finishLookup = resolve;
			}),
		);
		const send = vi.fn().mockResolvedValue(undefined);
		setMailTransport(send);

		const response = await request(app)
			.post("/admin-users/password-reset/request")
			.send({ email: "admin@example.com" });

		expect(response.status).toBe(202);
		expect(response.body).toEqual({ message: genericMessage });
		expect(send).not.toHaveBeenCalled();

		finishLookup([{ id: 1, email: "admin@example.com" }]);
		await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
	});

	it("returns 202 and sends a link for an existing email", async () => {
		hoisted.client.adminUser.findMany.mockResolvedValue([
			{ id: 1, email: "admin@example.com" },
		]);
		const send = vi.fn().mockResolvedValue(undefined);
		setMailTransport(send);

		const response = await request(app)
			.post("/admin-users/password-reset/request")
			.send({ email: "Admin@Example.com" });

		expect(response.status).toBe(202);
		expect(response.body).toEqual({ message: genericMessage });
		await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
		expect(hoisted.client.adminUser.findMany).toHaveBeenCalledWith({
			where: {
				email: { equals: "admin@example.com", mode: "insensitive" },
			},
			take: 2,
		});

		const mail = send.mock.calls[0][0];
		expect(mail.to).toBe("admin@example.com");
		expect(mail.text).toContain(
			"http://localhost:3000/reset-password#token=",
		);
		expect(mail.text).not.toContain("reset-password?token=");

		const rawToken = mail.text.match(/token=([^\s]+)/)?.[1];
		expect(rawToken).toBeTruthy();
		expect(
			hoisted.client.adminPasswordResetToken.create,
		).toHaveBeenCalledWith({
			data: expect.objectContaining({
				adminUserId: 1,
				tokenHash: expect.stringMatching(/^[a-f0-9]{64}$/),
			}),
		});
		expect(
			hoisted.client.adminPasswordResetToken.create.mock.calls[0][0].data
				.tokenHash,
		).not.toBe(rawToken);
	});

	it("returns 202 and sends nothing for an unknown email", async () => {
		hoisted.client.adminUser.findMany.mockResolvedValue([]);
		const send = vi.fn().mockResolvedValue(undefined);
		setMailTransport(send);

		const response = await request(app)
			.post("/admin-users/password-reset/request")
			.send({ email: "nobody@example.com" });

		expect(response.status).toBe(202);
		expect(response.body).toEqual({ message: genericMessage });
		await vi.waitFor(() =>
			expect(hoisted.client.adminUser.findMany).toHaveBeenCalled(),
		);
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(send).not.toHaveBeenCalled();
		expect(
			hoisted.client.adminPasswordResetToken.create,
		).not.toHaveBeenCalled();
	});

	it("fails closed when more than one account shares the email", async () => {
		hoisted.client.adminUser.findMany.mockResolvedValue([
			{ id: 1, email: "admin@example.com" },
			{ id: 2, email: "admin@example.com" },
		]);
		const send = vi.fn().mockResolvedValue(undefined);
		setMailTransport(send);
		const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});

		const response = await request(app)
			.post("/admin-users/password-reset/request")
			.send({ email: "admin@example.com" });

		expect(response.status).toBe(202);
		await vi.waitFor(() => expect(warn).toHaveBeenCalled());
		expect(send).not.toHaveBeenCalled();
		expect(
			hoisted.client.adminPasswordResetToken.create,
		).not.toHaveBeenCalled();
	});

	it("returns 400 for an invalid email", async () => {
		const response = await request(app)
			.post("/admin-users/password-reset/request")
			.send({ email: "not-an-email" });

		expect(response.status).toBe(400);
		expect(hoisted.client.adminUser.findMany).not.toHaveBeenCalled();
	});

	it("returns 202 when the mail transport fails", async () => {
		hoisted.client.adminUser.findMany.mockResolvedValue([
			{ id: 1, email: "admin@example.com" },
		]);
		setMailTransport(
			vi
				.fn()
				.mockRejectedValue(
					Object.assign(
						new Error(
							"550 5.1.1 <admin@example.com>: Recipient rejected",
						),
						{ code: "EENVELOPE", responseCode: 550 },
					),
				),
		);
		const error = vi.spyOn(logger, "error").mockImplementation(() => {});

		const response = await request(app)
			.post("/admin-users/password-reset/request")
			.send({ email: "admin@example.com" });

		expect(response.status).toBe(202);
		expect(response.body).toEqual({ message: genericMessage });
		await vi.waitFor(() => expect(error).toHaveBeenCalled());
		expect(error).toHaveBeenCalledWith(
			{
				error: { name: "Error", code: "EENVELOPE", status: 550 },
				email: expect.any(String),
			},
			"[password-reset] unable to send email",
		);
		// The SMTP answer quoted the full address. The log keeps only the
		// masked address.
		expect(JSON.stringify(error.mock.calls)).not.toContain(
			"admin@example.com",
		);
	});
});
