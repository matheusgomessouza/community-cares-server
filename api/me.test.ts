import request from "supertest";
import * as jose from "jose";
import type { Express } from "express";
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";

const hoisted = vi.hoisted(() => {
	process.env.AUTH_SECRET_KEY = "test-secret";
	const mocks = {
		userFindUnique: vi.fn(),
		userDeleteMany: vi.fn(),
		refreshDeleteMany: vi.fn(),
		refreshFindMany: vi.fn(),
		executeRaw: vi.fn(async () => 1),
		pendingUpdateMany: vi.fn(),
		recordEvent: vi.fn(),
		listForUser: vi.fn(),
		exportForUser: vi.fn(),
		consentsForUser: vi.fn(),
		assistantUsageFindMany: vi.fn(),
	};
	const tx = {
		$executeRaw: mocks.executeRaw,
		refreshToken: { deleteMany: mocks.refreshDeleteMany },
		user: { deleteMany: mocks.userDeleteMany },
		pendingLocations: { updateMany: mocks.pendingUpdateMany },
	};
	return {
		...mocks,
		transaction: vi.fn(
			async (run: (client: typeof tx) => Promise<unknown>) => run(tx),
		),
	};
});

vi.mock("env.js", () => ({
	envs: {
		AUTH_SECRET_KEY: "test-secret",
		REFRESH_SECRET_KEY: "test-refresh-secret",
		DATABASE_URL: "postgres://test:test@localhost:5432/test",
		GITHUB_CLIENT_ID: "test-client-id",
		GITHUB_CLIENT_SECRET: "test-client-secret",
		GOOGLE_CLIENT_ID: "test-google-id",
		GOOGLE_REDIRECT_URI: "http://localhost:3000",
		GOOGLE_SECRET: "test-google-secret",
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
		user = {
			findUnique: hoisted.userFindUnique,
			deleteMany: hoisted.userDeleteMany,
		};
		refreshToken = {
			deleteMany: hoisted.refreshDeleteMany,
			findMany: hoisted.refreshFindMany,
		};
		assistantUsage = { findMany: hoisted.assistantUsageFindMany };
		$transaction = hoisted.transaction;
	},
}));

vi.mock("api/repositories/achievements-repository.js", () => ({
	AchievementsRepository: class {
		recordEvent = hoisted.recordEvent;
		listForUser = hoisted.listForUser;
		exportForUser = hoisted.exportForUser;
	},
	AccountGoneError: class AccountGoneError extends Error {},
	UnknownPlaceError: class UnknownPlaceError extends Error {},
}));

vi.mock("api/repositories/ranking-repository.js", async (importOriginal) => ({
	...(await importOriginal<
		typeof import("api/repositories/ranking-repository.js")
	>()),
	RankingRepository: class {
		consentsForUser = hoisted.consentsForUser;
	},
}));

import { logger } from "api/lib/logger.js";
import {
	AccountGoneError,
	UnknownPlaceError,
} from "api/repositories/achievements-repository.js";
import { ACHIEVEMENTS } from "api/lib/achievements-catalog.js";
import { userKey } from "api/routes/me.js";
import {
	createAccessToken,
	createRefreshToken,
} from "api/services/auth-tokens.js";

const account = {
	id: "user-1",
	provider: "github",
	providerUserId: "12345",
	adultConfirmedOn: new Date("2026-12-19T00:00:00.000Z"),
	adultTextVersion: "2026-12-19",
	rankingEligibleOn: new Date("2027-01-04T00:00:00.000Z"),
	approvedSuggestions: 1,
	filterUseOn: new Date("2026-12-20T00:00:00.000Z"),
	filterUseCount: 4,
	nickname: "Ana_Maria",
	nicknameKey: "ana_maria",
	nicknameSetOn: new Date("2026-12-21T00:00:00.000Z"),
	rankingOptIn: true,
};

let app: Express;

beforeAll(async () => {
	app = (await import("./index.js")).app;
});

beforeEach(() => {
	vi.clearAllMocks();
	hoisted.userFindUnique.mockImplementation(
		async ({ where }: { where: { provider_providerUserId: object } }) =>
			JSON.stringify(where.provider_providerUserId) ===
			JSON.stringify({ provider: "github", providerUserId: "12345" })
				? account
				: null,
	);
	hoisted.userDeleteMany.mockResolvedValue({ count: 1 });
	hoisted.refreshDeleteMany.mockResolvedValue({ count: 2 });
	hoisted.refreshFindMany.mockResolvedValue([
		{
			tokenHash: "a".repeat(64),
			expiresAt: new Date("2027-01-18T12:00:00.000Z"),
		},
	]);
	hoisted.exportForUser.mockResolvedValue({
		unlocks: [
			{
				achievement: "welcome",
				catalogVersion: 1,
				unlockedOn: new Date("2026-12-20T00:00:00.000Z"),
			},
		],
		usageDays: [{ day: new Date("2026-12-20T00:00:00.000Z") }],
		openedPlaces: [
			{ locationId: 7, openedOn: new Date("2026-12-20T00:00:00.000Z") },
		],
		pendingSuggestions: [
			{
				id: 31,
				name: "Casa de Apoio",
				type: "shelter",
				address: "Rua A, 10",
				contact: "+55 11 5555-0000",
				coords: { latitude: -23.5, longitude: -46.6 },
				image_url:
					"https://bucket.example.com/locations/0b5e2c1a-1111-4222-8333-944455556666.jpg",
				createdAt: new Date("2026-12-22T13:00:00.000Z"),
				authorSubject: "github:12345",
			},
			{
				id: 32,
				name: "Cozinha Solidária",
				type: "food",
				address: "Rua B, 20",
				contact: "",
				coords: { latitude: -23.6, longitude: -46.7 },
				image_url: null,
				createdAt: null,
			},
		],
	});
	hoisted.listForUser.mockResolvedValue({
		unlocks: [
			{
				achievement: "welcome",
				unlockedOn: new Date("2026-12-20T00:00:00.000Z"),
			},
			{
				achievement: "mapper",
				unlockedOn: new Date("2026-12-21T00:00:00.000Z"),
			},
			{
				achievement: "first_aid",
				unlockedOn: new Date("2026-12-21T00:00:00.000Z"),
			},
		],
		usageDays: 2,
	});
	hoisted.recordEvent.mockResolvedValue({ counted: true, unlocked: [] });
	hoisted.assistantUsageFindMany.mockResolvedValue([
		{ day: new Date("2026-12-20T00:00:00.000Z"), count: 3 },
	]);
	hoisted.consentsForUser.mockResolvedValue([
		{
			optIn: true,
			textVersion: "2027-01-10",
			at: new Date("2027-01-10T15:04:05.000Z"),
		},
	]);
});

afterEach(() => {
	vi.restoreAllMocks();
});

async function bearer(payload: jose.JWTPayload) {
	return `Bearer ${await createAccessToken(payload)}`;
}

describe("GET /me", () => {
	it("returns the account record and no profile data", async () => {
		const res = await request(app)
			.get("/me")
			.set(
				"Authorization",
				await bearer({ sub: "github:12345", name: "Test User" }),
			);

		expect(res.status).toBe(200);
		expect(res.headers["cache-control"]).toBe("no-store");
		expect(res.body).toEqual({
			sessions: [
				{
					tokenHash: "a".repeat(64),
					expiresAt: "2027-01-18T12:00:00.000Z",
				},
			],
			account: {
				provider: "github",
				providerUserId: "12345",
				adultConfirmedOn: "2026-12-19",
				adultTextVersion: "2026-12-19",
				rankingEligibleOn: "2027-01-04",
				approvedSuggestions: 1,
				filterUseOn: "2026-12-20",
				filterUseCount: 4,
				nickname: "Ana_Maria",
				nicknameKey: "ana_maria",
				nicknameSetOn: "2026-12-21",
				rankingOptIn: true,
			},
			rankingConsents: [
				{
					optIn: true,
					textVersion: "2027-01-10",
					at: "2027-01-10T15:04:05.000Z",
				},
			],
			achievements: [
				{ id: "welcome", catalogVersion: 1, unlockedOn: "2026-12-20" },
			],
			usageDays: ["2026-12-20"],
			openedPlaces: [{ locationId: 7, openedOn: "2026-12-20" }],
			assistantUsage: [{ day: "2026-12-20", count: 3 }],
			pendingSuggestions: [
				{
					id: 31,
					name: "Casa de Apoio",
					type: "shelter",
					address: "Rua A, 10",
					contact: "+55 11 5555-0000",
					coords: { latitude: -23.5, longitude: -46.6 },
					imageUrl:
						"https://bucket.example.com/locations/0b5e2c1a-1111-4222-8333-944455556666.jpg",
					createdAt: "2026-12-22T13:00:00.000Z",
				},
				{
					id: 32,
					name: "Cozinha Solidária",
					type: "food",
					address: "Rua B, 20",
					contact: "",
					coords: { latitude: -23.6, longitude: -46.7 },
					imageUrl: null,
					createdAt: null,
				},
			],
		});
		expect(hoisted.exportForUser).toHaveBeenCalledWith(
			"user-1",
			"github:12345",
		);
		expect(hoisted.consentsForUser).toHaveBeenCalledWith("user-1");
		expect(hoisted.refreshFindMany).toHaveBeenCalledWith({
			where: { subject: "github:12345" },
			select: { tokenHash: true, expiresAt: true },
			orderBy: { expiresAt: "asc" },
		});
	});

	it("returns a fixed message when the sessions cannot be read", async () => {
		const error = vi.spyOn(logger, "error").mockImplementation(() => {});
		hoisted.refreshFindMany.mockRejectedValueOnce(
			Object.assign(new Error("Can't reach db.internal:5432"), {
				name: "PrismaClientInitializationError",
				errorCode: "P1001",
			}),
		);

		const res = await request(app)
			.get("/me")
			.set("Authorization", await bearer({ sub: "github:12345" }));

		expect(res.status).toBe(500);
		expect(res.body).toEqual({
			message: "Error: Could not read the account, please try again.",
		});
		expect(error).toHaveBeenCalledWith(
			{ db: { name: "PrismaClientInitializationError", code: "P1001" } },
			"GET /me failed",
		);
	});

	it("refuses a request without a valid access token", async () => {
		const expired = await new jose.SignJWT({ sub: "github:12345" })
			.setProtectedHeader({ alg: "HS256", typ: "at+jwt" })
			.setIssuedAt(1_700_000_000)
			.setExpirationTime(1_700_000_900)
			.sign(new TextEncoder().encode("test-secret"));
		const otherKey = await new jose.SignJWT({ sub: "github:12345" })
			.setProtectedHeader({ alg: "HS256", typ: "at+jwt" })
			.setExpirationTime("15m")
			.sign(new TextEncoder().encode("another-secret"));

		const sameKeyRefresh = await new jose.SignJWT({ sub: "github:12345" })
			.setProtectedHeader({ alg: "HS256", typ: "refresh+jwt" })
			.setExpirationTime("30d")
			.sign(new TextEncoder().encode("test-secret"));

		for (const authorization of [
			undefined,
			"Basic abc",
			"Bearer not-a-jwt",
			`Bearer ${expired}`,
			`Bearer ${otherKey}`,
			`Bearer ${await createRefreshToken({ sub: "github:12345" })}`,
			// auth-tokens.ts signs refresh tokens with AUTH_SECRET_KEY when
			// REFRESH_SECRET_KEY is not set. Only the typ header then keeps a
			// 30-day refresh token from passing as an access token.
			`Bearer ${sameKeyRefresh}`,
		]) {
			const call = request(app).get("/me");
			if (authorization) call.set("Authorization", authorization);
			const res = await call;

			expect(res.status).toBe(401);
		}
		expect(hoisted.userFindUnique).not.toHaveBeenCalled();
	});

	it("refuses an admin token even when its sub looks like a user", async () => {
		const res = await request(app)
			.get("/me")
			.set(
				"Authorization",
				await bearer({ sub: "github:12345", role: "admin" }),
			);

		expect(res.status).toBe(401);
		expect(hoisted.userFindUnique).not.toHaveBeenCalled();
	});

	it("asks for a new mobile sign-in when no account exists", async () => {
		for (const sub of [
			"github:999",
			"google:12345",
			"admin",
			"github:1x",
		]) {
			const res = await request(app)
				.get("/me")
				.set("Authorization", await bearer({ sub }));

			expect(res.status).toBe(403);
			expect(res.body.code).toBe("adult_confirmation_required");
		}
	});
});

describe("DELETE /me", () => {
	it("deletes the account and every session in 1 transaction", async () => {
		const res = await request(app)
			.delete("/me")
			.set("Authorization", await bearer({ sub: "github:12345" }));

		expect(res.status).toBe(204);
		expect(hoisted.transaction).toHaveBeenCalledTimes(1);
		expect(hoisted.refreshDeleteMany).toHaveBeenCalledWith({
			where: { subject: "github:12345" },
		});
		expect(hoisted.userDeleteMany).toHaveBeenCalledWith({
			where: { id: "user-1" },
		});
		// The lock of the subject comes first, so a refresh of the subject
		// that already started ends before the deletion.
		expect(hoisted.executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
			hoisted.refreshDeleteMany.mock.invocationCallOrder[0],
		);
		// The author link of the waiting suggestions goes with the account.
		expect(hoisted.pendingUpdateMany).toHaveBeenCalledWith({
			where: { authorSubject: "github:12345" },
			data: { authorSubject: null },
		});
		expect(hoisted.executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
			hoisted.pendingUpdateMany.mock.invocationCallOrder[0],
		);
	});

	it("deletes nothing for a request without an account", async () => {
		const res = await request(app)
			.delete("/me")
			.set("Authorization", await bearer({ sub: "google:12345" }));

		expect(res.status).toBe(403);
		expect(hoisted.transaction).not.toHaveBeenCalled();
	});

	it("returns a fixed message and logs no token when the database fails", async () => {
		const error = vi.spyOn(logger, "error").mockImplementation(() => {});
		hoisted.transaction.mockRejectedValueOnce(
			Object.assign(new Error("Can't reach database server"), {
				name: "PrismaClientInitializationError",
				errorCode: "P1001",
			}),
		);
		const authorization = await bearer({ sub: "github:12345" });

		const res = await request(app)
			.delete("/me")
			.set("Authorization", authorization);

		expect(res.status).toBe(500);
		expect(res.body).toEqual({
			message: "Error: Could not delete the account, please try again.",
		});
		const logged = JSON.stringify(
			error.mock.calls.map(([first]) => first),
			(_key, value: unknown) =>
				typeof value === "object" && value !== null && "socket" in value
					? undefined
					: value,
		);
		expect(logged).not.toContain(authorization.slice(7));
	});
});

describe("GET /me/achievements", () => {
	it("returns the catalog with the unlock dates, the public points and the progress", async () => {
		const res = await request(app)
			.get("/me/achievements")
			.set("Authorization", await bearer({ sub: "github:12345" }));

		expect(res.status).toBe(200);
		expect(res.headers["cache-control"]).toBe("no-store");
		expect(res.body.catalogVersion).toBe(1);
		// Welcome 10 + Mapper 50. First aid is private and has no points.
		expect(res.body.points).toBe(60);
		expect(res.body.achievements).toHaveLength(ACHIEVEMENTS.length);
		expect(res.body.achievements).toContainEqual({
			id: "first_aid",
			points: 0,
			public: false,
			unlockedOn: "2026-12-21",
		});
		expect(res.body.achievements).toContainEqual({
			id: "guide",
			points: 10,
			public: true,
			unlockedOn: null,
		});
		expect(res.body.progress).toEqual({
			usageDays: 2,
			approvedSuggestions: 1,
		});
		expect(hoisted.listForUser).toHaveBeenCalledWith("user-1");
	});

	it("asks for a new mobile sign-in without an account", async () => {
		const res = await request(app)
			.get("/me/achievements")
			.set("Authorization", await bearer({ sub: "google:12345" }));

		expect(res.status).toBe(403);
		expect(hoisted.listForUser).not.toHaveBeenCalled();
	});
});

describe("POST /me/events", () => {
	async function send(body: unknown, sub = "github:12345") {
		return await request(app)
			.post("/me/events")
			.set("Authorization", await bearer({ sub }))
			.send(body as object);
	}

	it("records the event for the account and returns the new unlocks", async () => {
		hoisted.recordEvent.mockResolvedValueOnce({
			counted: true,
			unlocked: [{ id: "welcome", points: 10, public: true, rule: {} }],
		});

		const res = await send({ type: "app_opened" });

		expect(res.status).toBe(200);
		expect(res.headers["cache-control"]).toBe("no-store");
		expect(res.body).toEqual({
			counted: true,
			unlocked: [{ id: "welcome", points: 10, public: true }],
		});
		expect(hoisted.recordEvent).toHaveBeenCalledWith(
			"user-1",
			"github:12345",
			{ type: "app_opened" },
		);
	});

	it("passes the place id of place_opened as a number", async () => {
		const res = await send({ type: "place_opened", placeId: "7" });

		expect(res.status).toBe(200);
		expect(hoisted.recordEvent).toHaveBeenCalledWith(
			"user-1",
			"github:12345",
			{
				type: "place_opened",
				placeId: 7,
			},
		);
	});

	it.each([
		[{}],
		[{ type: "map_opened" }],
		[{ type: ["app_opened"] }],
		[{ type: "place_opened" }],
		[{ type: "place_opened", placeId: "0x7" }],
		[{ type: "place_opened", placeId: -1 }],
		[{ type: "filter_used", placeId: 7 }],
	])("refuses the body %j", async (body) => {
		const res = await send(body);

		expect(res.status).toBe(400);
		expect(hoisted.recordEvent).not.toHaveBeenCalled();
	});

	it("checks the account before it reads the body", async () => {
		const res = await request(app).post("/me/events").send({ type: "x" });

		expect(res.status).toBe(401);
		const other = await send({ type: "app_opened" }, "google:12345");
		expect(other.status).toBe(403);
		expect(other.body.code).toBe("adult_confirmation_required");
		expect(hoisted.recordEvent).not.toHaveBeenCalled();
	});

	it("answers the no-account 403 when DELETE /me won the lock", async () => {
		hoisted.recordEvent.mockRejectedValueOnce(new AccountGoneError());

		const res = await send({ type: "app_opened" });

		expect(res.status).toBe(403);
		expect(res.body.code).toBe("adult_confirmation_required");
	});

	it("answers 400 for a place that does not exist", async () => {
		hoisted.recordEvent.mockRejectedValueOnce(new UnknownPlaceError());

		const res = await send({ type: "place_opened", placeId: 99 });

		expect(res.status).toBe(400);
		expect(res.body).toEqual({
			message: "Error: placeId does not match a location.",
		});
	});

	it("logs no place id and no token when the database fails", async () => {
		const error = vi.spyOn(logger, "error").mockImplementation(() => {});
		hoisted.recordEvent.mockRejectedValueOnce(
			Object.assign(
				new Error("Can't reach db.internal:5432 for place 4242"),
				{
					name: "PrismaClientInitializationError",
					errorCode: "P1001",
				},
			),
		);
		const authorization = await bearer({ sub: "github:12345" });

		const res = await request(app)
			.post("/me/events")
			.set("Authorization", authorization)
			.send({ type: "place_opened", placeId: 4242 });

		expect(res.status).toBe(500);
		expect(JSON.stringify(res.body)).not.toContain("4242");
		expect(error).toHaveBeenCalledWith(
			{ db: { name: "PrismaClientInitializationError", code: "P1001" } },
			"POST /me/events failed",
		);
		const logged = JSON.stringify(
			error.mock.calls.map(([first]) => first),
			(_key, value: unknown) =>
				typeof value === "object" && value !== null && "socket" in value
					? undefined
					: value,
		);
		expect(logged).not.toContain("4242");
		expect(logged).not.toContain(authorization.slice(7));
	});

	it("counts the event budget per account, not per address", () => {
		const key = (id: string) =>
			userKey({} as never, { locals: { user: { id } } } as never);

		expect(key("user-1")).toBe("user:user-1");
		expect(key("user-2")).not.toBe(key("user-1"));
	});
});
