import request from "supertest";
import * as jose from "jose";
import type { JWTPayload } from "jose";
import type { Express } from "express";
import { logger } from "api/lib/logger.js";
import {
	createAccessToken,
	createRefreshToken,
	setRefreshCookie,
} from "api/services/auth-tokens.js";
import {
	expect,
	describe,
	it,
	vi,
	beforeAll,
	beforeEach,
	MockInstance,
	afterEach,
} from "vitest";

// Define types for Prisma queries
type AdminUserFindUniqueArgs = {
	where: {
		username: string;
	};
};

// Hoisted references so vi.mock can access them
const hoisted = vi.hoisted(() => ({
	swaggerLoaded: vi.fn(),
	refreshRotate: vi.fn(),
	refreshSave: vi.fn(),
	refreshRevoke: vi.fn(),
	mockLocations: [
		{
			id: 1,
			name: "Place A",
			type: "shelter",
			address: "123 St",
			contact: "555-0001",
			coords: { lat: 1, lng: 2 },
		},
		{
			id: 2,
			name: "Place B",
			type: "clinic",
			address: "456 Ave",
			contact: "555-0002",
			coords: { lat: 3, lng: 4 },
		},
	],
	mockPendingLocations: [
		{
			id: 10,
			name: "Pending A",
			type: "shelter",
			address: "789 Rd",
			contact: "555-0003",
			coords: { lat: 5, lng: 6 },
			image_url:
				"https://bucket.s3.sa-east-1.amazonaws.com/locations/0b6f2c1e-9d3a-4f5b-8c7d-1e2f3a4b5c6d.webp",
		},
		{
			id: 11,
			name: "Pending B",
			type: "food",
			address: "101 Blvd",
			contact: "555-0004",
			coords: { lat: 7, lng: 8 },
			image_url: null,
		},
	],
	pendingFindMany: vi.fn(),
	locationsFindMany: vi.fn(),
	txLocationsCreate: vi.fn(),
	txPendingDeleteMany: vi.fn(),
	txPendingFindUnique: vi.fn(),
	txRefreshFindUnique: vi.fn(),
	txPendingCount: vi.fn(),
	lockSubject: vi.fn(),
	awardSuggestion: vi.fn(),
	pendingCreate: vi.fn(),
	findUnique: vi.fn(),
	pendingDelete: vi.fn(),
	locationsCreate: vi.fn(),
	adminUserCreate: vi.fn(),
	adminUserFindMany: vi.fn(),
	locationsUpdate: vi.fn(),
	jwtVerify: vi.fn(),
	fetch: vi.fn(),
	uploadImage: vi.fn(),
	validateGithubToken: vi.fn(),
	validateGoogleToken: vi.fn(),
	verifyRefreshToken: vi.fn(),
	userUpsert: vi.fn(),
}));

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
		FRONTEND_ORIGIN: "http://localhost:3000",
		ADMIN_FRONTEND_URL: "http://localhost:3001",
		AWS_REGION: "sa-east-1",
		AWS_ACCESS_KEY_ID: "test-key-id",
		AWS_SECRET_ACCESS_KEY: "test-secret",
		S3_BUCKET: "test-bucket",
		S3_PUBLIC_BASE_URL: "https://test-bucket.s3.sa-east-1.amazonaws.com",
	},
}));

vi.mock("api/lib/github.js", () => {
	return { exchangeCodeGithub: vi.fn() };
});
vi.mock("api/lib/google.js", () => ({ exchangeCodeGoogle: vi.fn() }));

vi.mock("api/middleware/token-validation.js", () => ({
	validateGithubToken: hoisted.validateGithubToken,
	validateGoogleToken: hoisted.validateGoogleToken,
}));

vi.mock("api/services/storage/s3.js", () => ({
	S3StorageService: class {
		uploadImage = hoisted.uploadImage;
	},
}));

vi.mock("jose", async (importOriginal) => {
	const mod = await importOriginal<typeof jose>();
	return {
		...mod,
		jwtVerify: hoisted.jwtVerify,
	};
});

vi.mock("@prisma/client", () => {
	const {
		mockLocations,
		mockPendingLocations,
		pendingFindMany,
		pendingCreate,
		findUnique,
		pendingDelete,
		locationsFindMany,
	} = hoisted;
	pendingFindMany.mockResolvedValue(mockPendingLocations);
	locationsFindMany.mockResolvedValue(mockLocations);
	return {
		PrismaClient: class {
			locations = {
				findMany: locationsFindMany,
				create: hoisted.locationsCreate,
				update: hoisted.locationsUpdate,
			};
			adminUser = {
				findUnique,
				findMany: hoisted.adminUserFindMany,
				create: hoisted.adminUserCreate,
			};
			pendingLocations = {
				findMany: pendingFindMany,
				create: pendingCreate,
				delete: pendingDelete,
			};
			user = { upsert: hoisted.userUpsert };
			// A separate tx client proves that the approval writes through the
			// transaction and not through the plain client.
			$transaction = (fn: (tx: unknown) => unknown) =>
				fn({
					locations: {
						create: hoisted.txLocationsCreate,
						findMany: hoisted.locationsFindMany,
					},
					pendingLocations: {
						deleteMany: hoisted.txPendingDeleteMany,
						findUnique: hoisted.txPendingFindUnique,
						create: hoisted.pendingCreate,
						count: hoisted.txPendingCount,
					},
					refreshToken: { findUnique: hoisted.txRefreshFindUnique },
				});
		},
	};
});

// argon2 is a default export with .verify()
vi.mock("argon2", () => ({
	default: {
		verify: vi.fn(),
		hash: vi.fn().mockResolvedValue("hashed-password"),
	},
}));

// Mock node-fetch
vi.mock("node-fetch", () => ({
	default: hoisted.fetch,
	// Needed for some versions of node-fetch or if used as default import
}));

// Mock auth tokens service
vi.mock("api/services/auth-tokens.js", () => ({
	createAccessToken: vi.fn().mockResolvedValue("mock-access-token"),
	createRefreshToken: vi.fn().mockResolvedValue("mock-refresh-token"),
	setRefreshCookie: vi.fn(),
	clearRefreshCookie: vi.fn(),
	verifyRefreshToken: hoisted.verifyRefreshToken,
}));

// Mock refresh tokens repository
vi.mock("api/repositories/refresh-tokens-repository.js", () => ({
	RefreshTokensRepository: class {
		save = hoisted.refreshSave;
		isRevoked = vi.fn().mockResolvedValue(false);
		rotate = hoisted.refreshRotate;
		revoke = hoisted.refreshRevoke;
	},
	lockSubject: hoisted.lockSubject,
	LOCKED_TRANSACTION: {},
	isAccountGone: (error: { code?: string }) => error?.code === "P2003",
	hashRefreshToken: (token: string) => `hash-of-${token}`,
}));

vi.mock("api/repositories/achievements-repository.js", () => ({
	awardApprovedSuggestion: hoisted.awardSuggestion,
	AchievementsRepository: class {},
	AccountGoneError: class extends Error {},
	UnknownPlaceError: class extends Error {},
}));

function prismaError(code: string) {
	return Object.assign(new Error(`Prisma error ${code}`), {
		name: "PrismaClientKnownRequestError",
		code,
	});
}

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

function databaseDown() {
	return Object.assign(
		new Error("Can't reach database server at `db.internal:5432`"),
		{ name: "PrismaClientInitializationError", errorCode: "P1001" },
	);
}

const ADULT_CONFIRMATION = {
	adult_confirmed: true,
	adult_text_version: "2026-12-19",
};
const WITHOUT_ADULT_CONFIRMATION = [
	{},
	{ adult_confirmed: false, adult_text_version: "2026-12-19" },
	{ adult_confirmed: "true", adult_text_version: "2026-12-19" },
	{ adult_confirmed: true },
	{ adult_confirmed: true, adult_text_version: "1999-01-01" },
];

let app: Express;
let exchangeCodeGithub: (
	code: string,
	codeVerifier: string,
	env: string,
) => Promise<{
	access_token: string;
	token_type: string;
	scope: string;
}>;
let exchangeCodeGoogle: (code: string) => Promise<
	| {
			access_token?: string | null | undefined;
			token_type?: string | null | undefined;
			scope?: string | undefined;
	  }
	| undefined
>;
let loggerErrorSpy: MockInstance;
let argon2: {
	verify: ReturnType<typeof vi.fn>;
};

vi.mock("../swagger.js", () => {
	hoisted.swaggerLoaded();
	return {
		default: {
			openapi: "3.0.0",
			info: { title: "test", version: "1" },
			paths: {},
		},
	};
});

beforeAll(async () => {
	// Import mock dependencies setup
	const module = await import("./index.js");
	app = module.app;

	const github = await import("api/lib/github.js");
	exchangeCodeGithub = github.exchangeCodeGithub as (
		code: string,
		codeVerifier: string,
		env: string,
	) => Promise<{
		access_token: string;
		token_type: string;
		scope: string;
	}>;

	const google = await import("api/lib/google.js");
	exchangeCodeGoogle = google.exchangeCodeGoogle;

	argon2 = (await import("argon2")).default as unknown as {
		verify: ReturnType<typeof vi.fn>;
	};
});

beforeEach(() => {
	vi.clearAllMocks();
	hoisted.txPendingFindUnique.mockResolvedValue({ authorSubject: null });
	hoisted.txPendingCount.mockResolvedValue(0);
	hoisted.locationsFindMany.mockResolvedValue(hoisted.mockLocations);
	hoisted.awardSuggestion.mockResolvedValue([]);
	hoisted.txRefreshFindUnique.mockResolvedValue({
		expiresAt: new Date(Date.now() + 60_000),
	});
	// verifyAdminRequest reads the admin of the token. Other usernames are
	// not in the database, so POST /admin-users can create them.
	hoisted.findUnique.mockImplementation(
		async (query: { where?: { username?: string } }) =>
			query?.where?.username === "admin"
				? { id: 1, username: "admin", passwordChangedAt: null }
				: null,
	);
	hoisted.adminUserFindMany.mockResolvedValue([]);
	process.env.AUTH_SECRET_KEY = "test-secret";
	hoisted.userUpsert.mockResolvedValue({ id: "account-1" });
	hoisted.refreshSave.mockResolvedValue(undefined);
	loggerErrorSpy = vi.spyOn(logger, "error").mockImplementation(() => {});
});

afterEach(() => {
	loggerErrorSpy.mockRestore();
});

describe("CORS", () => {
	it("allows the preflight of the public site with credentials", async () => {
		const res = await request(app)
			.options("/auth/refresh")
			.set("Origin", "http://localhost:3000")
			.set("Access-Control-Request-Method", "POST");

		expect(res.headers["access-control-allow-origin"]).toBe(
			"http://localhost:3000",
		);
		expect(res.headers["access-control-allow-credentials"]).toBe("true");
	});

	it("allows the preflight of the admin without credentials", async () => {
		const res = await request(app)
			.options("/admin-users/authenticate")
			.set("Origin", "http://localhost:3001")
			.set("Access-Control-Request-Method", "POST")
			.set("Access-Control-Request-Headers", "content-type");

		expect(res.headers["access-control-allow-origin"]).toBe(
			"http://localhost:3001",
		);
		expect(res.headers["access-control-allow-credentials"]).toBeUndefined();
	});

	it("gives no allow header to another origin and keeps Vary", async () => {
		const res = await request(app)
			.options("/admin-users/authenticate")
			.set("Origin", "https://evil.example")
			.set("Access-Control-Request-Method", "POST");

		expect(res.headers["access-control-allow-origin"]).toBeUndefined();
		expect(res.headers.vary).toContain("Origin");
	});
});

describe("API docs", () => {
	it("load on the first request and not in the boot", async () => {
		expect(hoisted.swaggerLoaded).not.toHaveBeenCalled();

		const first = await request(app).get("/api-docs/");
		const second = await request(app).get("/api-docs/");

		expect(first.status).toBe(200);
		expect(first.text).toContain("Swagger UI");
		expect(second.status).toBe(200);
		expect(hoisted.swaggerLoaded).toHaveBeenCalledTimes(1);
	});
});

describe("Health Check", () => {
	it("GET / returns 200", async () => {
		const res = await request(app).get("/");
		expect(res.status).toBe(200);
		expect(res.text).toBe("Server is running");
	});
});

describe("POST /authenticate", () => {
	it("returns 200 and the tokens", async () => {
		(exchangeCodeGithub as unknown as MockInstance).mockResolvedValue({
			access_token: "token123",
			token_type: "bearer",
			scope: "read:user",
		});
		hoisted.fetch.mockResolvedValue({
			ok: true,
			text: async () =>
				JSON.stringify({
					id: 12345,
					name: "Test User",
					login: "testuser",
					avatar_url: "http://avatar.url",
					email: "test@example.com",
				}),
		});

		const res = await request(app).post("/users/authenticate/github").send({
			code: "valid-code",
			env: "dev",
			adult_confirmed: true,
			adult_text_version: "2026-12-19",
		});

		expect(res.status).toBe(200);
		expect(res.headers["cache-control"]).toBe("no-store");
		expect(res.body).toEqual({
			access_token: "mock-access-token",
			refresh_token: "mock-refresh-token",
			provider: {
				access_token: "token123",
			},
		});
		expect(exchangeCodeGithub).toHaveBeenCalledWith(
			"valid-code",
			undefined,
			"dev",
		);
	});

	it("refuses an app or website sign-in without the 18+ confirmation", async () => {
		for (const env of ["mobile", "web"]) {
			for (const body of WITHOUT_ADULT_CONFIRMATION) {
				const res = await request(app)
					.post("/users/authenticate/github")
					.send({ code: "valid-code", env, ...body });

				expect(res.status).toBe(400);
				expect(res.body.code).toBe("adult_confirmation_required");
			}
		}
		// The code stays unused, so GitHub never gives a token for it.
		expect(exchangeCodeGithub).not.toHaveBeenCalled();
		expect(hoisted.userUpsert).not.toHaveBeenCalled();
	});

	it("records the mobile account with the Brazilian date and no profile data", async () => {
		vi.useFakeTimers({
			now: new Date("2026-12-20T01:30:00Z"),
			toFake: ["Date"],
		});
		(exchangeCodeGithub as unknown as MockInstance).mockResolvedValue({
			access_token: "token123",
		});
		hoisted.fetch.mockResolvedValue({
			ok: true,
			text: async () =>
				JSON.stringify({
					id: 12345,
					name: "Test User",
					login: "testuser",
					email: "test@example.com",
					created_at: "2026-12-05T10:00:00Z",
				}),
		});

		const res = await request(app).post("/users/authenticate/github").send({
			code: "valid-code",
			env: "mobile",
			adult_confirmed: true,
			adult_text_version: "2026-12-19",
		});
		vi.useRealTimers();

		expect(res.status).toBe(200);
		expect(hoisted.userUpsert).toHaveBeenCalledTimes(1);
		const [{ where, create, update }] = hoisted.userUpsert.mock.calls[0];
		expect(where).toEqual({
			provider_providerUserId: {
				provider: "github",
				providerUserId: "12345",
			},
		});
		expect(create).toEqual({
			provider: "github",
			providerUserId: "12345",
			adultConfirmedOn: new Date("2026-12-19T00:00:00.000Z"),
			adultTextVersion: "2026-12-19",
			rankingEligibleOn: new Date("2027-01-04T00:00:00.000Z"),
		});
		expect(update).toEqual({
			adultConfirmedOn: new Date("2026-12-19T00:00:00.000Z"),
			adultTextVersion: "2026-12-19",
			rankingEligibleOn: new Date("2027-01-04T00:00:00.000Z"),
		});
		expect(JSON.stringify(create)).not.toMatch(/Test User|testuser|test@/);
		expect(hoisted.refreshSave).toHaveBeenCalledWith(
			"mock-refresh-token",
			"github:12345",
			"account-1",
		);
	});

	it.each([
		["the account was deleted during the sign-in", "P2003"],
		["the database is down", "P1001"],
	])(
		"gives no tokens and logs only the error summary when %s",
		async (_case, code) => {
			(exchangeCodeGithub as unknown as MockInstance).mockResolvedValue({
				access_token: "token123",
			});
			hoisted.fetch.mockResolvedValue({
				ok: true,
				text: async () =>
					JSON.stringify({ id: 12345, login: "testuser" }),
			});
			hoisted.refreshSave.mockRejectedValueOnce(
				Object.assign(
					new Error("Can't reach db.internal:5432 token123"),
					{
						name: "PrismaClientKnownRequestError",
						code,
					},
				),
			);

			const res = await request(app)
				.post("/users/authenticate/github")
				.send({
					code: "valid-code",
					env: "mobile",
					adult_confirmed: true,
					adult_text_version: "2026-12-19",
				});

			expect(res.status).toBe(500);
			expect(res.body).toEqual({ message: "Failed to save the session" });
			expect(loggerErrorSpy).toHaveBeenCalledWith(
				{ db: { name: "PrismaClientKnownRequestError", code } },
				"Could not save the session",
			);
			expect(logText(loggerErrorSpy.mock.calls)).not.toMatch(
				/db\.internal|token123/,
			);
		},
	);

	it("keeps the earlier ranking date when GitHub gives no created_at", async () => {
		(exchangeCodeGithub as unknown as MockInstance).mockResolvedValue({
			access_token: "token123",
		});
		hoisted.fetch.mockResolvedValue({
			ok: true,
			text: async () => JSON.stringify({ id: 12345, login: "testuser" }),
		});

		const res = await request(app).post("/users/authenticate/github").send({
			code: "valid-code",
			env: "mobile",
			adult_confirmed: true,
			adult_text_version: "2026-12-19",
		});

		expect(res.status).toBe(200);
		const [{ create, update }] = hoisted.userUpsert.mock.calls[0];
		expect(create.rankingEligibleOn).toBeNull();
		expect(update).not.toHaveProperty("rankingEligibleOn");
	});

	it("gives no tokens when the account cannot be saved", async () => {
		(exchangeCodeGithub as unknown as MockInstance).mockResolvedValue({
			access_token: "token123",
		});
		hoisted.fetch.mockResolvedValue({
			ok: true,
			text: async () => JSON.stringify({ id: 12345, login: "testuser" }),
		});
		hoisted.userUpsert.mockRejectedValueOnce(databaseDown());

		const res = await request(app).post("/users/authenticate/github").send({
			code: "valid-code",
			env: "mobile",
			adult_confirmed: true,
			adult_text_version: "2026-12-19",
		});

		expect(res.status).toBe(500);
		expect(res.body).toEqual({ message: "Failed to save the account" });
		expect(hoisted.refreshSave).not.toHaveBeenCalled();
		expect(logText(loggerErrorSpy.mock.calls)).not.toContain("token123");
	});

	it("keeps the web sign-in without an account record", async () => {
		(exchangeCodeGithub as unknown as MockInstance).mockResolvedValue({
			access_token: "token123",
		});
		hoisted.fetch.mockResolvedValue({
			ok: true,
			text: async () => JSON.stringify({ id: 12345, login: "testuser" }),
		});

		const res = await request(app)
			.post("/users/authenticate/github")
			.send({ code: "valid-code", env: "web", ...ADULT_CONFIRMATION });

		expect(res.status).toBe(200);
		expect(hoisted.userUpsert).not.toHaveBeenCalled();
	});

	it("returns 500 on exchange error", async () => {
		(exchangeCodeGithub as unknown as MockInstance).mockRejectedValue(
			new Error("boom"),
		);

		const res = await request(app).post("/users/authenticate/github").send({
			code: "bad-code",
			env: "dev",
			adult_confirmed: true,
			adult_text_version: "2026-12-19",
		});

		expect(res.status).toBe(500);
		expect(res.body).toEqual({
			message: "Failed to exchange the GitHub code",
		});
		expect(exchangeCodeGithub).toHaveBeenCalled();
	});
});

describe("POST /authenticate-admin", () => {
	it("returns 200 with a JWT when password matches", async () => {
		const changedAt = new Date("2026-12-11T12:00:00.900Z");
		hoisted.findUnique.mockResolvedValue({
			id: 1,
			username: "alice",
			password: "hashed",
			passwordChangedAt: changedAt,
		});
		argon2.verify.mockResolvedValue(true);

		const res = await request(app)
			.post("/admin-users/authenticate")
			.send({ username: "alice", password: "secret" });

		expect(res.status).toBe(200);
		expect(res.body).toEqual({
			message: "Authentication successfully done.",
			token: expect.any(String),
		});
		expect(hoisted.findUnique).toHaveBeenCalledWith({
			where: { username: "alice" },
		} as AdminUserFindUniqueArgs);
		expect(res.headers["cache-control"]).toBe("no-store");
		expect(vi.mocked(createAccessToken)).toHaveBeenCalledWith({
			sub: "alice",
			role: "admin",
			pwv: changedAt.getTime(),
		});
		expect(vi.mocked(createRefreshToken)).not.toHaveBeenCalled();
		expect(hoisted.refreshSave).not.toHaveBeenCalled();
		expect(vi.mocked(setRefreshCookie)).not.toHaveBeenCalled();
		expect(res.headers["set-cookie"]).toBeUndefined();
	});

	it("gives no refresh token when the client asks for the web flow", async () => {
		hoisted.findUnique.mockResolvedValue({
			id: 1,
			username: "alice",
			password: "hashed",
		});
		argon2.verify.mockResolvedValue(true);

		const res = await request(app)
			.post("/admin-users/authenticate")
			.send({ username: "alice", password: "secret", env: "web" });

		expect(res.status).toBe(200);
		expect(res.body).toEqual({
			message: "Authentication successfully done.",
			token: expect.any(String),
		});
		expect(vi.mocked(createRefreshToken)).not.toHaveBeenCalled();
		expect(hoisted.refreshSave).not.toHaveBeenCalled();
		expect(vi.mocked(setRefreshCookie)).not.toHaveBeenCalled();
		expect(res.headers["set-cookie"]).toBeUndefined();
	});

	it("returns 401 when password is incorrect", async () => {
		hoisted.findUnique.mockResolvedValue({
			id: 1,
			username: "alice",
			password: "hashed",
		});
		argon2.verify.mockResolvedValue(false);

		const res = await request(app)
			.post("/admin-users/authenticate")
			.send({ username: "alice", password: "wrong" });

		expect(res.status).toBe(401);
		expect(res.body).toEqual({
			message: "Error: Invalid username or password.",
		});
	});

	it("returns 401 when user is not found", async () => {
		hoisted.findUnique.mockResolvedValue(null);

		const res = await request(app)
			.post("/admin-users/authenticate")
			.send({ username: "not-a-user", password: "password" });

		expect(res.status).toBe(401);
		expect(res.body).toEqual({
			message: "Error: Invalid username or password.",
		});
		// argon2 also runs for an unknown username, so the answer time does
		// not tell which usernames exist.
		expect(argon2.verify).toHaveBeenCalledWith(
			"hashed-password",
			"password",
		);
	});

	it("returns 400 when the username is not a string", async () => {
		const res = await request(app)
			.post("/admin-users/authenticate")
			.send({ username: { contains: "a" }, password: "secret" });

		expect(res.status).toBe(400);
		expect(hoisted.findUnique).not.toHaveBeenCalled();
	});

	it("returns 400 when username or password is not provided", async () => {
		const res1 = await request(app)
			.post("/admin-users/authenticate")
			.send({ username: "alice" });
		expect(res1.status).toBe(400);
		expect(res1.body).toEqual({
			message: "Error: Username and password are required",
		});

		const res2 = await request(app)
			.post("/admin-users/authenticate")
			.send({ password: "password" });
		expect(res2.status).toBe(400);
		expect(res2.body).toEqual({
			message: "Error: Username and password are required",
		});
	});

	it("returns 500 when a server error occurs", async () => {
		hoisted.findUnique.mockRejectedValue(new Error("db error"));

		const res = await request(app)
			.post("/admin-users/authenticate")
			.send({ username: "alice", password: "secret" });

		expect(res.status).toBe(500);
		expect(res.body).toEqual({
			message: "Error: Unable to authenticate, please try again.",
		});
		expect(loggerErrorSpy).toHaveBeenCalledWith(
			{ db: { name: "Error", code: undefined } },
			"POST /admin-users/authenticate failed",
		);
	});
});

describe("POST /authenticate-google", () => {
	it("returns 200 and the tokens", async () => {
		(exchangeCodeGoogle as unknown as MockInstance).mockResolvedValue({
			access_token: "g-token",
			token_type: "Bearer",
			scope: "profile email",
		});
		hoisted.fetch.mockResolvedValue({
			ok: true,
			text: async () =>
				JSON.stringify({
					names: [{ displayName: "Google User" }],
					emailAddresses: [{ value: "google@example.com" }],
					resourceName: "people/123",
				}),
		});

		const res = await request(app)
			.post("/users/authenticate/google")
			.send({ code: "valid-code", ...ADULT_CONFIRMATION });

		expect(res.status).toBe(200);
		expect(res.body).toEqual({
			access_token: "mock-access-token",
			refresh_token: "mock-refresh-token",
			provider: {
				access_token: "g-token",
			},
		});
		expect(exchangeCodeGoogle).toHaveBeenCalledWith("valid-code");
		expect(hoisted.refreshSave).toHaveBeenCalledWith(
			"mock-refresh-token",
			"google:123",
			null,
		);
	});

	it("refuses a Google sign-in without the 18+ confirmation", async () => {
		for (const body of WITHOUT_ADULT_CONFIRMATION) {
			const res = await request(app)
				.post("/users/authenticate/google")
				.send({ code: "valid-code", env: "web", ...body });

			expect(res.status).toBe(400);
			expect(res.body.code).toBe("adult_confirmation_required");
		}
		// The code stays unused, so Google never gives a token for it.
		expect(exchangeCodeGoogle).not.toHaveBeenCalled();
		expect(hoisted.refreshSave).not.toHaveBeenCalled();
	});

	it("logs only the error summary when the Google session save fails", async () => {
		(exchangeCodeGoogle as unknown as MockInstance).mockResolvedValue({
			access_token: "g-token",
		});
		hoisted.fetch.mockResolvedValue({
			ok: true,
			text: async () => JSON.stringify({ resourceName: "people/123" }),
		});
		hoisted.refreshSave.mockRejectedValueOnce(
			Object.assign(new Error("Can't reach db.internal:5432"), {
				name: "PrismaClientInitializationError",
				errorCode: "P1001",
			}),
		);

		const res = await request(app)
			.post("/users/authenticate/google")
			.send({ code: "valid-code", env: "web", ...ADULT_CONFIRMATION });

		expect(res.status).toBe(500);
		expect(res.body).toEqual({ message: "Failed to save the session" });
		expect(logText(loggerErrorSpy.mock.calls)).not.toContain("db.internal");
	});

	it("returns 500 on exchange error", async () => {
		(exchangeCodeGoogle as unknown as MockInstance).mockRejectedValue(
			new Error("boom"),
		);

		const res = await request(app)
			.post("/users/authenticate/google")
			.send({ code: "bad-code", env: "web", ...ADULT_CONFIRMATION });

		expect(res.status).toBe(500);
		expect(res.body).toEqual({
			message: "Failed to exchange the Google code",
		});
		expect(loggerErrorSpy).toHaveBeenCalledWith(
			{ err: expect.any(Error) },
			"Error exchanging code for token",
		);
	});
});

describe("GET /locations", () => {
	it("returns 200 and a list of locations", async () => {
		const res = await request(app).get("/locations");
		expect(res.status).toBe(200);
		expect(res.body).toEqual({
			message: "Locations retrieved successfully",
			payload: hoisted.mockLocations,
		});
	});
});

const userToken = {
	payload: { sub: "github:1", provider: "github" },
	protectedHeader: { alg: "HS256" },
};
const adminToken = {
	payload: { sub: "admin", role: "admin" },
	protectedHeader: { alg: "HS256" },
};
const newLocation = {
	name: "Place",
	type: "shelter",
	address: "1 St",
	contact: "555",
	coords: { latitude: 1, longitude: 2 },
};

const invalidCoords: Array<[string, unknown]> = [
	["no coords", undefined],
	["coords as text", { latitude: "-26.9", longitude: "-49.07" }],
	["a latitude above 90", { latitude: 91, longitude: -49 }],
	["a longitude below -180", { latitude: -26.9, longitude: -181 }],
	["coords as a list", [-26.9, -49.07]],
	["the point (0, 0)", { latitude: 0, longitude: 0 }],
];

describe("POST /locations", () => {
	it("returns 401 without a token", async () => {
		const res = await request(app).post("/locations").send(newLocation);
		expect(res.status).toBe(401);
		expect(hoisted.locationsCreate).not.toHaveBeenCalled();
	});

	it("returns 401 for a token with a bad signature", async () => {
		hoisted.jwtVerify.mockRejectedValue(new Error("bad signature"));
		const res = await request(app)
			.post("/locations")
			.set("Authorization", "Bearer bad-token___.e30.sig")
			.send(newLocation);
		expect(res.status).toBe(401);
		expect(hoisted.locationsCreate).not.toHaveBeenCalled();
	});

	it("returns 403 for a valid token of an app user", async () => {
		hoisted.jwtVerify.mockResolvedValue(userToken);
		const res = await request(app)
			.post("/locations")
			.set("Authorization", "Bearer user-token__.e30.sig")
			.send(newLocation);
		expect(res.status).toBe(403);
		expect(hoisted.locationsCreate).not.toHaveBeenCalled();
	});

	it("creates the location for an admin token", async () => {
		hoisted.jwtVerify.mockResolvedValue(adminToken);
		hoisted.locationsCreate.mockResolvedValue({});
		const res = await request(app)
			.post("/locations")
			.set("Authorization", "Bearer admin-token_.e30.sig")
			.send({
				...newLocation,
				image_url:
					"https://test-bucket.s3.sa-east-1.amazonaws.com/locations/0b6f2c1e-9d3a-4f5b-8c7d-1e2f3a4b5c6d.webp",
			});
		expect(res.status).toBe(201);
		expect(hoisted.locationsCreate).toHaveBeenCalledWith({
			data: expect.objectContaining({
				name: "Place",
				image_url:
					"https://test-bucket.s3.sa-east-1.amazonaws.com/locations/0b6f2c1e-9d3a-4f5b-8c7d-1e2f3a4b5c6d.webp",
			}),
		});
	});

	it("returns 401 without a token, also for invalid coords", async () => {
		const res = await request(app)
			.post("/locations")
			.send({ ...newLocation, coords: { latitude: 0, longitude: 0 } });
		expect(res.status).toBe(401);
	});

	it.each(invalidCoords)(
		"returns 400 for %s and publishes nothing",
		async (_label, coords) => {
			hoisted.jwtVerify.mockResolvedValue(adminToken);
			const res = await request(app)
				.post("/locations")
				.set("Authorization", "Bearer admin-token_.e30.sig")
				.send({ ...newLocation, coords });
			expect(res.status).toBe(400);
			expect(res.body.message).toMatch(/coords/);
			expect(hoisted.locationsCreate).not.toHaveBeenCalled();
		},
	);

	it.each(invalidCoords)(
		"returns 400 for %s on approval and keeps the pending row",
		async (_label, coords) => {
			hoisted.jwtVerify.mockResolvedValue(adminToken);
			const res = await request(app)
				.post("/locations")
				.set("Authorization", "Bearer admin-token_.e30.sig")
				.send({ ...newLocation, id: 10, coords });
			expect(res.status).toBe(400);
			expect(hoisted.txPendingDeleteMany).not.toHaveBeenCalled();
			expect(hoisted.txLocationsCreate).not.toHaveBeenCalled();
		},
	);

	it.each([
		["on the equator", { latitude: 0, longitude: -49.07 }],
		["on the prime meridian", { latitude: -26.9, longitude: 0 }],
	])("publishes a point %s", async (_label, coords) => {
		hoisted.jwtVerify.mockResolvedValue(adminToken);
		hoisted.locationsCreate.mockResolvedValue({});
		const res = await request(app)
			.post("/locations")
			.set("Authorization", "Bearer admin-token_.e30.sig")
			.send({ ...newLocation, coords });
		expect(res.status).toBe(201);
	});

	it("stores only the latitude and the longitude", async () => {
		hoisted.jwtVerify.mockResolvedValue(adminToken);
		hoisted.locationsCreate.mockResolvedValue({});
		const res = await request(app)
			.post("/locations")
			.set("Authorization", "Bearer admin-token_.e30.sig")
			.send({
				...newLocation,
				coords: { latitude: -26.9, longitude: -49.07, zoom: 12 },
			});
		expect(res.status).toBe(201);
		expect(hoisted.locationsCreate.mock.calls[0][0].data.coords).toEqual({
			latitude: -26.9,
			longitude: -49.07,
		});
	});
});

describe("POST /admin-users", () => {
	const newAdmin = {
		name: "Ana",
		username: "ana",
		email: "Ana@Example.com",
		password: "a-long-password",
	};

	it("returns 401 without a token and creates no admin", async () => {
		const res = await request(app).post("/admin-users").send(newAdmin);
		expect(res.status).toBe(401);
		expect(hoisted.adminUserCreate).not.toHaveBeenCalled();
	});

	it("returns 403 for a valid token of an app user", async () => {
		hoisted.jwtVerify.mockResolvedValue(userToken);
		const res = await request(app)
			.post("/admin-users")
			.set("Authorization", "Bearer user-token__.e30.sig")
			.send(newAdmin);
		expect(res.status).toBe(403);
		expect(hoisted.adminUserCreate).not.toHaveBeenCalled();
	});

	it("creates the admin for an admin token", async () => {
		hoisted.jwtVerify.mockResolvedValue(adminToken);
		hoisted.adminUserCreate.mockResolvedValue({ id: 7 });
		const res = await request(app)
			.post("/admin-users")
			.set("Authorization", "Bearer admin-token_.e30.sig")
			.send(newAdmin);
		expect(res.status).toBe(201);
		expect(res.body.payload).toBeUndefined();
		expect(hoisted.adminUserCreate).toHaveBeenCalledWith({
			data: {
				name: "Ana",
				username: "ana",
				email: "ana@example.com",
				password: "hashed-password",
			},
			select: { id: true },
		});
	});

	it("logs which admin created the account, without the e-mail or the password", async () => {
		const infoSpy = vi.spyOn(logger, "info").mockImplementation(() => {});
		hoisted.jwtVerify.mockResolvedValue(adminToken);
		hoisted.adminUserCreate.mockResolvedValue({ id: 7 });
		await request(app)
			.post("/admin-users")
			.set("Authorization", "Bearer admin-token_.e30.sig")
			.send(newAdmin);

		const created = infoSpy.mock.calls.find(
			(call) => call[1] === "admin user created",
		);
		infoSpy.mockRestore();
		expect(created?.[0]).toEqual({ createdBy: "admin", adminUserId: 7 });
		expect(JSON.stringify(created)).not.toMatch(
			/example\.com|a-long-password/i,
		);
	});

	it("returns 400 when another admin has the e-mail, in any case", async () => {
		hoisted.jwtVerify.mockResolvedValue(adminToken);
		hoisted.adminUserFindMany.mockResolvedValue([{ id: 3 }]);
		const res = await request(app)
			.post("/admin-users")
			.set("Authorization", "Bearer admin-token_.e30.sig")
			.send(newAdmin);
		expect(res.status).toBe(400);
		expect(res.body.message).toBe("Error: This e-mail is already in use.");
		expect(hoisted.adminUserFindMany).toHaveBeenCalledWith({
			where: {
				email: { equals: "ana@example.com", mode: "insensitive" },
			},
			take: 1,
		});
		expect(hoisted.adminUserCreate).not.toHaveBeenCalled();
	});

	it.each([
		["a password of 7 characters", { password: "1234567" }],
		["a password of 129 characters", { password: "a".repeat(129) }],
		["an invalid e-mail", { email: "ana-at-example" }],
		["a blank name", { name: "   " }],
		["a blank username", { username: "" }],
		["a username of 51 characters", { username: "a".repeat(51) }],
		["no password", { password: undefined }],
		["a password that is not a string", { password: 12345678 }],
	])("returns 400 for %s and creates no admin", async (_label, change) => {
		hoisted.jwtVerify.mockResolvedValue(adminToken);
		const res = await request(app)
			.post("/admin-users")
			.set("Authorization", "Bearer admin-token_.e30.sig")
			.send({ ...newAdmin, ...change });
		expect(res.status).toBe(400);
		expect(hoisted.adminUserFindMany).not.toHaveBeenCalled();
		expect(hoisted.adminUserCreate).not.toHaveBeenCalled();
	});

	it("accepts a password of 8 and of 128 characters", async () => {
		hoisted.jwtVerify.mockResolvedValue(adminToken);
		hoisted.adminUserCreate.mockResolvedValue({ id: 8 });
		for (const password of ["12345678", "a".repeat(128)]) {
			const res = await request(app)
				.post("/admin-users")
				.set("Authorization", "Bearer admin-token_.e30.sig")
				.send({ ...newAdmin, password });
			expect(res.status).toBe(201);
		}
	});

	it("returns 400 when the username is already in use", async () => {
		hoisted.jwtVerify.mockResolvedValue(adminToken);
		hoisted.adminUserCreate.mockRejectedValue(prismaError("P2002"));
		const res = await request(app)
			.post("/admin-users")
			.set("Authorization", "Bearer admin-token_.e30.sig")
			.send(newAdmin);
		expect(res.status).toBe(400);
		expect(res.body.message).toBe(
			"Error: This username is already in use.",
		);
	});

	it("returns 500 when the database is down, and logs only the error class and code", async () => {
		hoisted.jwtVerify.mockResolvedValue(adminToken);
		hoisted.adminUserCreate.mockRejectedValue(databaseDown());
		const res = await request(app)
			.post("/admin-users")
			.set("Authorization", "Bearer admin-token_.e30.sig")
			.send(newAdmin);
		expect(res.status).toBe(500);
		expect(JSON.stringify(res.body)).not.toContain("db.internal");
		expect(loggerErrorSpy).toHaveBeenCalledWith(
			{ db: { name: "PrismaClientInitializationError", code: "P1001" } },
			"POST /admin-users failed",
		);
	});
});

describe("PATCH /locations", () => {
	it("returns 403 for a valid token of an app user", async () => {
		hoisted.jwtVerify.mockResolvedValue(userToken);
		const res = await request(app)
			.patch("/locations")
			.set("Authorization", "Bearer user-token__.e30.sig")
			.send({ field: { id: 1, type: "name", info: "New" } });
		expect(res.status).toBe(403);
		expect(hoisted.locationsUpdate).not.toHaveBeenCalled();
	});

	it.each(["id", "role", "__proto__"])(
		"returns 400 when field.type is %s",
		async (type) => {
			hoisted.jwtVerify.mockResolvedValue(adminToken);
			const res = await request(app)
				.patch("/locations")
				.set("Authorization", "Bearer admin-token_.e30.sig")
				.send({ field: { id: 1, type, info: "x" } });
			expect(res.status).toBe(400);
			expect(hoisted.locationsUpdate).not.toHaveBeenCalled();
		},
	);

	it("returns 400 for an image_url from another host", async () => {
		hoisted.jwtVerify.mockResolvedValue(adminToken);
		const res = await request(app)
			.patch("/locations")
			.set("Authorization", "Bearer admin-token_.e30.sig")
			.send({
				field: {
					id: 1,
					type: "image_url",
					info: "https://evil.example/locations/a.webp",
				},
			});
		expect(res.status).toBe(400);
		expect(hoisted.locationsUpdate).not.toHaveBeenCalled();
	});

	it("returns 400 for an image_url that leaves locations/", async () => {
		hoisted.jwtVerify.mockResolvedValue(adminToken);
		const res = await request(app)
			.patch("/locations")
			.set("Authorization", "Bearer admin-token_.e30.sig")
			.send({
				field: {
					id: 1,
					type: "image_url",
					info: "https://test-bucket.s3.sa-east-1.amazonaws.com/locations/../private/x.png",
				},
			});
		expect(res.status).toBe(400);
		expect(hoisted.locationsUpdate).not.toHaveBeenCalled();
	});

	it("updates an editable field for an admin token", async () => {
		hoisted.jwtVerify.mockResolvedValue(adminToken);
		hoisted.locationsUpdate.mockResolvedValue({});
		const res = await request(app)
			.patch("/locations")
			.set("Authorization", "Bearer admin-token_.e30.sig")
			.send({ field: { id: 1, type: "name", info: "New" } });
		expect(res.status).toBe(200);
		expect(hoisted.locationsUpdate).toHaveBeenCalledWith({
			where: { id: 1 },
			data: { name: "New" },
		});
	});

	it.each(invalidCoords)(
		"returns 400 when the new coords is %s",
		async (_label, info) => {
			hoisted.jwtVerify.mockResolvedValue(adminToken);
			const res = await request(app)
				.patch("/locations")
				.set("Authorization", "Bearer admin-token_.e30.sig")
				.send({ field: { id: 1, type: "coords", info } });
			expect(res.status).toBe(400);
			expect(res.body.message).toMatch(/coords/);
			expect(hoisted.locationsUpdate).not.toHaveBeenCalled();
		},
	);

	it("writes only the latitude and the longitude of new coords", async () => {
		hoisted.jwtVerify.mockResolvedValue(adminToken);
		hoisted.locationsUpdate.mockResolvedValue({});
		const res = await request(app)
			.patch("/locations")
			.set("Authorization", "Bearer admin-token_.e30.sig")
			.send({
				field: {
					id: 1,
					type: "coords",
					info: { latitude: -26.9, longitude: -49.07, zoom: 12 },
				},
			});
		expect(res.status).toBe(200);
		expect(hoisted.locationsUpdate).toHaveBeenCalledWith({
			where: { id: 1 },
			data: { coords: { latitude: -26.9, longitude: -49.07 } },
		});
	});
});

describe("GET /admin-users/me", () => {
	it("returns 401 without a token", async () => {
		const res = await request(app).get("/admin-users/me");
		expect(res.status).toBe(401);
	});

	it("returns 403 for a valid token of an app user", async () => {
		hoisted.jwtVerify.mockResolvedValue(userToken);
		const res = await request(app)
			.get("/admin-users/me")
			.set("Authorization", "Bearer user-token__.e30.sig");
		expect(res.status).toBe(403);
	});

	it("returns only the name and the username of the admin of the token", async () => {
		hoisted.jwtVerify.mockResolvedValue(adminToken);
		hoisted.findUnique.mockResolvedValue({
			id: 1,
			name: "Ana Admin",
			username: "admin",
			email: "ana@example.com",
			password: "argon2-hash",
			passwordChangedAt: null,
		});
		const res = await request(app)
			.get("/admin-users/me")
			.set("Authorization", "Bearer admin-token_.e30.sig");
		expect(res.status).toBe(200);
		expect(res.body).toEqual({
			payload: { name: "Ana Admin", username: "admin" },
		});
		expect(res.headers["cache-control"]).toContain("no-store");
	});
});

describe("GET /pending-locations", () => {
	it("returns 401 without a token", async () => {
		const res = await request(app).get("/pending-locations");
		expect(res.status).toBe(401);
		expect(hoisted.pendingFindMany).not.toHaveBeenCalled();
	});

	it("returns 403 for a valid token of an app user", async () => {
		hoisted.jwtVerify.mockResolvedValue(userToken);
		const res = await request(app)
			.get("/pending-locations")
			.set("Authorization", "Bearer user-token__.e30.sig");
		expect(res.status).toBe(403);
		expect(hoisted.pendingFindMany).not.toHaveBeenCalled();
	});

	it("returns 200 and a list of pending locations for an admin token", async () => {
		hoisted.jwtVerify.mockResolvedValue(adminToken);
		const res = await request(app)
			.get("/pending-locations")
			.set("Authorization", "Bearer admin-token_.e30.sig");
		expect(res.status).toBe(200);
		expect(res.body).toEqual({
			message: "Pending locations retrieved successfully",
			payload: hoisted.mockPendingLocations,
		});
		expect(res.headers["cache-control"]).toBe("no-store");
		// ADR-002: no route returns the author of a suggestion.
		const [query] = hoisted.pendingFindMany.mock.calls[0];
		expect(query.select).toMatchObject({ id: true, name: true });
		expect(query.select).not.toHaveProperty("authorSubject");
	});

	it("sends no-store also on the 401, before the admin check", async () => {
		const res = await request(app).get("/pending-locations");
		expect(res.headers["cache-control"]).toBe("no-store");
	});
});

describe("DELETE /pending-location/:id", () => {
	it("returns 401 when Authorization header is missing", async () => {
		const res = await request(app).delete("/pending-locations/10");
		expect(res.status).toBe(401);
		expect(res.body).toEqual({ message: "Unauthorized" });
	});

	it("returns 401 when JWT is expired", async () => {
		hoisted.jwtVerify.mockRejectedValue(
			new jose.errors.JWTExpired("expired", {} as JWTPayload),
		);

		const res = await request(app)
			.delete("/pending-locations/10")
			.set("Authorization", "Bearer expired-token___.e30.sig");

		expect(res.status).toBe(401);
		expect(hoisted.pendingDelete).not.toHaveBeenCalled();
	});

	it("returns 401 when JWT verification fails with other error", async () => {
		hoisted.jwtVerify.mockRejectedValue(new Error("bad token"));

		const res = await request(app)
			.delete("/pending-locations/10")
			.set("Authorization", "Bearer bad-token___.e30.sig");

		expect(res.status).toBe(401);
		expect(hoisted.pendingDelete).not.toHaveBeenCalled();
	});

	it("returns 403 for a valid token of an app user", async () => {
		hoisted.jwtVerify.mockResolvedValue({
			payload: { sub: "github:1", provider: "github" },
			protectedHeader: { alg: "HS256" },
		});

		const res = await request(app)
			.delete("/pending-locations/10")
			.set("Authorization", "Bearer user-token__.e30.sig");

		expect(res.status).toBe(403);
		expect(hoisted.pendingDelete).not.toHaveBeenCalled();
	});

	it("deletes the pending location for an admin token", async () => {
		hoisted.jwtVerify.mockResolvedValue({
			payload: { sub: "admin", role: "admin" },
			protectedHeader: { alg: "HS256" },
		});
		hoisted.pendingDelete.mockResolvedValue({});

		const res = await request(app)
			.delete("/pending-locations/10")
			.set("Authorization", "Bearer admin-token_.e30.sig");

		expect(res.status).toBe(200);
		expect(hoisted.pendingDelete).toHaveBeenCalledWith({
			where: { id: 10 },
		});
	});
});

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const WEBP = Buffer.from([
	0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
]);

describe("POST /uploads", () => {
	it("returns 401 without a Bearer token", async () => {
		const res = await request(app).post("/uploads");

		expect(res.status).toBe(401);
		expect(res.body).toEqual({ message: "Unauthorized" });
	});

	it("returns 400 when the provider is missing", async () => {
		const res = await request(app)
			.post("/uploads")
			.set("Authorization", "Bearer token___.e30.sig")
			.attach("image", JPEG, "photo.jpg");

		expect(res.status).toBe(400);
		expect(res.body).toEqual({
			message: "Error: provider must be github or google.",
		});
	});

	it("returns 400 when the file is not an image", async () => {
		const res = await request(app)
			.post("/uploads")
			.set("Authorization", "Bearer token___.e30.sig")
			.field("provider", "github")
			.attach("image", Buffer.from("not an image"), "photo.txt");

		expect(res.status).toBe(400);
		expect(res.body).toEqual({
			message: "Error: image must be JPEG, PNG or WEBP.",
		});
	});

	it("returns 400 when the file is above 10 MB", async () => {
		const res = await request(app)
			.post("/uploads")
			.set("Authorization", "Bearer token___.e30.sig")
			.field("provider", "github")
			.attach("image", Buffer.alloc(10 * 1024 * 1024 + 1), "photo.jpg");

		expect(res.status).toBe(400);
		expect(res.body).toEqual({
			message: "Error: image must be 10 MB or smaller.",
		});
	});

	it("returns 401 when the token is not valid", async () => {
		hoisted.validateGithubToken.mockResolvedValue(401);

		const res = await request(app)
			.post("/uploads")
			.set("Authorization", "Bearer expired_.e30.sig")
			.field("provider", "github")
			.attach("image", JPEG, "photo.jpg");

		expect(res.status).toBe(401);
		expect(res.body).toEqual({
			message: "Error: could not upload the image. | Token expired",
		});
	});

	it("returns 201 and the public URL from the storage service", async () => {
		hoisted.validateGithubToken.mockResolvedValue(200);
		hoisted.uploadImage.mockResolvedValue(
			"https://test-bucket.s3.sa-east-1.amazonaws.com/locations/new.webp",
		);

		const res = await request(app)
			.post("/uploads")
			.set("Authorization", "Bearer token___.e30.sig")
			.field("provider", "github")
			.attach("image", WEBP, {
				filename: "photo.webp",
				contentType: "image/webp",
			});

		expect(res.status).toBe(201);
		expect(res.body).toEqual({
			url: "https://test-bucket.s3.sa-east-1.amazonaws.com/locations/new.webp",
		});
		expect(hoisted.uploadImage).toHaveBeenCalledWith({
			buffer: WEBP,
			extension: "webp",
			contentType: "image/webp",
		});
	});

	it("uses the Google validator for the google provider", async () => {
		hoisted.validateGoogleToken.mockResolvedValue(200);
		hoisted.uploadImage.mockResolvedValue("https://bucket/locations/a.jpg");

		const res = await request(app)
			.post("/uploads")
			.set("Authorization", "Bearer google-token")
			.field("provider", "google")
			.attach("image", JPEG, "photo.jpg");

		expect(res.status).toBe(201);
		expect(hoisted.validateGoogleToken).toHaveBeenCalledWith(
			"google-token",
		);
	});

	it("accepts the refresh cookie without a Bearer token", async () => {
		hoisted.verifyRefreshToken.mockResolvedValue({ sub: "github:1" });
		hoisted.uploadImage.mockResolvedValue(
			"https://bucket/locations/cookie.jpg",
		);

		const res = await request(app)
			.post("/uploads")
			.set("Cookie", "refresh=session-token")
			.attach("image", JPEG, "photo.jpg");

		expect(res.status).toBe(201);
		expect(res.body).toEqual({
			url: "https://bucket/locations/cookie.jpg",
		});
	});

	it("returns 401 when the refresh cookie is invalid", async () => {
		hoisted.verifyRefreshToken.mockResolvedValue(null);

		const res = await request(app)
			.post("/uploads")
			.set("Cookie", "refresh=bad-token")
			.attach("image", JPEG, "photo.jpg");

		expect(res.status).toBe(401);
		expect(res.body).toEqual({ message: "Unauthorized" });
	});

	it("returns 500 when S3 rejects the upload", async () => {
		hoisted.validateGithubToken.mockResolvedValue(200);
		hoisted.uploadImage.mockRejectedValue(new Error("AccessDenied"));

		const res = await request(app)
			.post("/uploads")
			.set("Authorization", "Bearer token___.e30.sig")
			.field("provider", "github")
			.attach("image", JPEG, "photo.jpg");

		expect(res.status).toBe(500);
		expect(res.body).toEqual({
			message: "Error: could not upload the image.",
		});
	});
});

describe("POST /pending-locations author link", () => {
	const body = {
		name: "Place",
		type: "shelter",
		address: "1 St",
		contact: "555",
		coords: { latitude: 1, longitude: 2 },
	};

	it.each([
		["a Google session", "google:abc"],
		["a session without a subject", undefined],
		["a subject that is not a GitHub id", "github:abc"],
	])("stores no author for %s", async (_label, sub) => {
		hoisted.verifyRefreshToken.mockResolvedValue(sub ? { sub } : {});
		hoisted.pendingCreate.mockResolvedValue({});

		const res = await request(app)
			.post("/pending-locations")
			.set("Cookie", "refresh=session-token")
			.send(body);

		expect(res.status).toBe(200);
		expect(hoisted.pendingCreate.mock.calls[0][0].data.authorSubject).toBe(
			undefined,
		);
	});

	it("saves the author under the lock of the subject while the session lives", async () => {
		hoisted.verifyRefreshToken.mockResolvedValue({ sub: "github:1" });
		hoisted.pendingCreate.mockResolvedValue({ id: 12 });

		const res = await request(app)
			.post("/pending-locations")
			.set("Cookie", "refresh=session-token")
			.send(body);

		expect(res.status).toBe(200);
		expect(hoisted.lockSubject).toHaveBeenCalledWith(
			expect.anything(),
			"github:1",
		);
		expect(hoisted.txRefreshFindUnique).toHaveBeenCalledWith({
			where: { tokenHash: "hash-of-session-token" },
			select: { expiresAt: true },
		});
		expect(hoisted.lockSubject.mock.invocationCallOrder[0]).toBeLessThan(
			hoisted.txRefreshFindUnique.mock.invocationCallOrder[0],
		);
	});

	it.each([
		["DELETE /me removed the session", null],
		["the session expired", { expiresAt: new Date(Date.now() - 1000) }],
	])("answers 401 and saves nothing when %s", async (_label, session) => {
		hoisted.verifyRefreshToken.mockResolvedValue({ sub: "github:1" });
		hoisted.txRefreshFindUnique.mockResolvedValueOnce(session);

		const res = await request(app)
			.post("/pending-locations")
			.set("Cookie", "refresh=session-token")
			.send(body);

		expect(res.status).toBe(401);
		expect(hoisted.pendingCreate).not.toHaveBeenCalled();
	});

	it("takes no lock for a suggestion without an author", async () => {
		hoisted.verifyRefreshToken.mockResolvedValue({ sub: "google:abc" });
		hoisted.pendingCreate.mockResolvedValue({ id: 12 });

		const res = await request(app)
			.post("/pending-locations")
			.set("Cookie", "refresh=session-token")
			.send(body);

		expect(res.status).toBe(200);
		expect(hoisted.lockSubject).not.toHaveBeenCalled();
	});

	it("returns the created row without the author", async () => {
		hoisted.verifyRefreshToken.mockResolvedValue({ sub: "github:1" });
		hoisted.pendingCreate.mockResolvedValue({ id: 12, name: "Place" });

		const res = await request(app)
			.post("/pending-locations")
			.set("Cookie", "refresh=session-token")
			.send(body);

		expect(res.status).toBe(200);
		expect(JSON.stringify(res.body)).not.toContain("github:1");
	});
});

describe("POST /pending-locations", () => {
	it("stores the image_url with the pending location", async () => {
		hoisted.validateGithubToken.mockResolvedValue(200);
		hoisted.pendingCreate.mockResolvedValue({});

		const res = await request(app)
			.post("/pending-locations")
			.set("Authorization", "Bearer token___.e30.sig")
			.send({
				name: "Place",
				type: "shelter",
				address: "1 St",
				contact: "555",
				coords: { latitude: 1, longitude: 2 },
				provider: "github",
				image_url:
					"https://test-bucket.s3.sa-east-1.amazonaws.com/locations/0b6f2c1e-9d3a-4f5b-8c7d-1e2f3a4b5c6d.webp",
			});

		expect(res.status).toBe(200);
		expect(hoisted.pendingCreate).toHaveBeenCalledWith({
			data: {
				name: "Place",
				type: "shelter",
				address: "1 St",
				contact: "555",
				coords: { latitude: 1, longitude: 2 },
				image_url:
					"https://test-bucket.s3.sa-east-1.amazonaws.com/locations/0b6f2c1e-9d3a-4f5b-8c7d-1e2f3a4b5c6d.webp",
				authorSubject: undefined,
			},
			select: expect.not.objectContaining({ authorSubject: true }),
		});
	});

	it("returns 400 when the image_url does not come from the bucket", async () => {
		const res = await request(app)
			.post("/pending-locations")
			.set("Authorization", "Bearer token___.e30.sig")
			.send({
				name: "Place",
				type: "shelter",
				address: "1 St",
				contact: "555",
				coords: { latitude: 1, longitude: 2 },
				provider: "github",
				image_url: "https://evil.example/locations/a.webp",
			});

		expect(res.status).toBe(400);
		expect(res.body).toEqual({
			message: "Error: image_url must come from POST /uploads.",
		});
		expect(hoisted.pendingCreate).not.toHaveBeenCalled();
	});

	it("stores no image_url when the client sends none", async () => {
		hoisted.validateGithubToken.mockResolvedValue(200);
		hoisted.pendingCreate.mockResolvedValue({});

		const res = await request(app)
			.post("/pending-locations")
			.set("Authorization", "Bearer token___.e30.sig")
			.send({
				name: "Place",
				type: "shelter",
				address: "1 St",
				contact: "555",
				coords: { latitude: 1, longitude: 2 },
				provider: "github",
			});

		expect(res.status).toBe(200);
		expect(hoisted.pendingCreate).toHaveBeenCalledWith({
			data: {
				name: "Place",
				type: "shelter",
				address: "1 St",
				contact: "555",
				coords: { latitude: 1, longitude: 2 },
				image_url: undefined,
				authorSubject: undefined,
			},
			select: expect.not.objectContaining({ authorSubject: true }),
		});
	});

	it("accepts the refresh cookie without a Bearer token", async () => {
		hoisted.verifyRefreshToken.mockResolvedValue({ sub: "github:1" });
		hoisted.pendingCreate.mockResolvedValue({});

		const res = await request(app)
			.post("/pending-locations")
			.set("Cookie", "refresh=session-token")
			.send({
				name: "Place",
				type: "shelter",
				address: "1 St",
				contact: "555",
				coords: { latitude: 1, longitude: 2 },
				image_url:
					"https://test-bucket.s3.sa-east-1.amazonaws.com/locations/0b6f2c1e-9d3a-4f5b-8c7d-1e2f3a4b5c6d.webp",
			});

		expect(res.status).toBe(200);
		expect(hoisted.pendingCreate).toHaveBeenCalledWith({
			data: expect.objectContaining({
				image_url:
					"https://test-bucket.s3.sa-east-1.amazonaws.com/locations/0b6f2c1e-9d3a-4f5b-8c7d-1e2f3a4b5c6d.webp",
				// The website session of a GitHub user links the suggestion to
				// the account that can earn the achievement.
				authorSubject: "github:1",
			}),
			select: expect.not.objectContaining({ authorSubject: true }),
		});
	});
});

describe("database failures", () => {
	const pendingBody = {
		name: "Place",
		type: "shelter",
		address: "1 St",
		contact: "555",
		coords: { latitude: 1, longitude: 2 },
		provider: "github",
	};

	it("GET /locations answers 500 without the database address", async () => {
		hoisted.locationsFindMany.mockRejectedValueOnce(databaseDown());
		const res = await request(app).get("/locations");
		expect(res.status).toBe(500);
		expect(JSON.stringify(res.body)).not.toContain("db.internal");
		expect(loggerErrorSpy).toHaveBeenCalledWith(
			{ db: { name: "PrismaClientInitializationError", code: "P1001" } },
			"GET /locations failed",
		);
	});

	it("GET /pending-locations answers 500 when the database is down", async () => {
		hoisted.jwtVerify.mockResolvedValue(adminToken);
		hoisted.pendingFindMany.mockRejectedValueOnce(databaseDown());
		const res = await request(app)
			.get("/pending-locations")
			.set("Authorization", "Bearer admin-token_.e30.sig");
		expect(res.status).toBe(500);
		expect(JSON.stringify(res.body)).not.toContain("db.internal");
	});

	it("admin routes answer 500 and not 401 when the admin lookup fails", async () => {
		hoisted.jwtVerify.mockResolvedValue(adminToken);
		hoisted.findUnique.mockRejectedValue(databaseDown());
		const res = await request(app)
			.get("/pending-locations")
			.set("Authorization", "Bearer admin-token_.e30.sig");
		expect(res.status).toBe(500);
		expect(hoisted.pendingFindMany).not.toHaveBeenCalled();
		expect(logText(loggerErrorSpy.mock.calls)).not.toContain("db.internal");
	});

	it("POST /pending-locations answers 500, so the site does not show a success", async () => {
		hoisted.validateGithubToken.mockResolvedValue(200);
		hoisted.pendingCreate.mockRejectedValueOnce(databaseDown());
		const res = await request(app)
			.post("/pending-locations")
			.set("Authorization", "Bearer token___.e30.sig")
			.send(pendingBody);
		expect(res.status).toBe(500);
		expect(JSON.stringify(res.body)).not.toContain("db.internal");
	});

	it("POST /pending-locations returns the new row", async () => {
		hoisted.validateGithubToken.mockResolvedValue(200);
		hoisted.pendingCreate.mockResolvedValueOnce({ id: 12, name: "Place" });
		const res = await request(app)
			.post("/pending-locations")
			.set("Authorization", "Bearer token___.e30.sig")
			.send(pendingBody);
		expect(res.status).toBe(200);
		expect(res.body).toEqual({
			message: "Pending Location successfully created!",
		});
	});

	it("POST /pending-locations answers a copy of a queued location as a new one", async () => {
		hoisted.validateGithubToken.mockResolvedValue(200);
		hoisted.pendingCreate.mockRejectedValueOnce(prismaError("P2002"));
		const res = await request(app)
			.post("/pending-locations")
			.set("Authorization", "Bearer token___.e30.sig")
			.send(pendingBody);
		expect(res.status).toBe(200);
		expect(res.body).toEqual({
			message: "Pending Location successfully created!",
		});
	});

	describe("POST /locations with the id of a pending location", () => {
		const approval = { ...newLocation, id: 10 };

		beforeEach(() => {
			hoisted.jwtVerify.mockResolvedValue(adminToken);
		});

		it("removes the pending row, then publishes the location", async () => {
			hoisted.txLocationsCreate.mockResolvedValueOnce({ id: 3 });
			hoisted.txPendingDeleteMany.mockResolvedValueOnce({ count: 1 });
			const res = await request(app)
				.post("/locations")
				.set("Authorization", "Bearer admin-token_.e30.sig")
				.send(approval);
			expect(res.status).toBe(201);
			expect(hoisted.txLocationsCreate).toHaveBeenCalledWith({
				data: expect.objectContaining({ name: "Place" }),
			});
			expect(hoisted.txPendingDeleteMany).toHaveBeenCalledWith({
				where: { id: 10 },
			});
			// The delete locks the pending row before the create, so a second
			// approval of the same row waits and then finds 0 rows.
			expect(
				hoisted.txPendingDeleteMany.mock.invocationCallOrder[0],
			).toBeLessThan(
				hoisted.txLocationsCreate.mock.invocationCallOrder[0],
			);
			expect(hoisted.locationsCreate).not.toHaveBeenCalled();
			expect(hoisted.pendingDelete).not.toHaveBeenCalled();
		});

		it.each(["10; drop", "0x10", " 5 ", "1e3", "010", "-1", 1.5])(
			"answers 400 for the id %j",
			async (id) => {
				const res = await request(app)
					.post("/locations")
					.set("Authorization", "Bearer admin-token_.e30.sig")
					.send({ ...approval, id });
				expect(res.status).toBe(400);
				expect(hoisted.txPendingDeleteMany).not.toHaveBeenCalled();
				expect(hoisted.txLocationsCreate).not.toHaveBeenCalled();
			},
		);

		it("accepts the id as a string of digits", async () => {
			hoisted.txPendingDeleteMany.mockResolvedValueOnce({ count: 1 });
			hoisted.txLocationsCreate.mockResolvedValueOnce({ id: 3 });
			const res = await request(app)
				.post("/locations")
				.set("Authorization", "Bearer admin-token_.e30.sig")
				.send({ ...approval, id: "10" });
			expect(res.status).toBe(201);
			expect(hoisted.txPendingDeleteMany).toHaveBeenCalledWith({
				where: { id: 10 },
			});
		});

		it("answers 409 when the location is already published", async () => {
			hoisted.txPendingDeleteMany.mockResolvedValueOnce({ count: 1 });
			hoisted.txLocationsCreate.mockRejectedValueOnce(
				prismaError("P2002"),
			);
			const res = await request(app)
				.post("/locations")
				.set("Authorization", "Bearer admin-token_.e30.sig")
				.send(approval);
			expect(res.status).toBe(409);
		});

		it("answers 404 and creates nothing when another admin already approved the row", async () => {
			hoisted.txPendingDeleteMany.mockResolvedValueOnce({ count: 0 });
			const res = await request(app)
				.post("/locations")
				.set("Authorization", "Bearer admin-token_.e30.sig")
				.send(approval);
			expect(res.status).toBe(404);
			expect(res.body).toEqual({
				message: "Error: The pending location does not exist.",
			});
			expect(hoisted.txLocationsCreate).not.toHaveBeenCalled();
		});

		it("awards the author after the publish, under the lock of the author", async () => {
			hoisted.txPendingFindUnique.mockResolvedValueOnce({
				authorSubject: "github:7",
			});
			hoisted.txPendingDeleteMany.mockResolvedValueOnce({ count: 1 });
			hoisted.txLocationsCreate.mockResolvedValueOnce({ id: 3 });

			const res = await request(app)
				.post("/locations")
				.set("Authorization", "Bearer admin-token_.e30.sig")
				.send(approval);

			expect(res.status).toBe(201);
			expect(hoisted.lockSubject).toHaveBeenCalledWith(
				expect.anything(),
				"github:7",
			);
			expect(hoisted.awardSuggestion).toHaveBeenCalledWith(
				expect.anything(),
				"github:7",
				expect.any(Date),
			);
			// DELETE /me locks the subject and then updates the pending row.
			// The same order here prevents a deadlock between the 2.
			const lock = hoisted.lockSubject.mock.invocationCallOrder[0];
			const remove =
				hoisted.txPendingDeleteMany.mock.invocationCallOrder[0];
			const create =
				hoisted.txLocationsCreate.mock.invocationCallOrder[0];
			const award = hoisted.awardSuggestion.mock.invocationCallOrder[0];
			expect(lock).toBeLessThan(remove);
			expect(create).toBeLessThan(award);
			expect(JSON.stringify(res.body)).not.toContain("github:7");
		});

		it("locks and awards nothing for a suggestion without an author", async () => {
			hoisted.txPendingDeleteMany.mockResolvedValueOnce({ count: 1 });
			hoisted.txLocationsCreate.mockResolvedValueOnce({ id: 3 });

			const res = await request(app)
				.post("/locations")
				.set("Authorization", "Bearer admin-token_.e30.sig")
				.send(approval);

			expect(res.status).toBe(201);
			expect(hoisted.lockSubject).not.toHaveBeenCalled();
			expect(hoisted.awardSuggestion).not.toHaveBeenCalled();
		});

		it.each([
			[
				"the row is gone",
				() =>
					hoisted.txPendingDeleteMany.mockResolvedValueOnce({
						count: 0,
					}),
				404,
			],
			[
				"the location exists",
				() => {
					hoisted.txPendingDeleteMany.mockResolvedValueOnce({
						count: 1,
					});
					hoisted.txLocationsCreate.mockRejectedValueOnce(
						prismaError("P2002"),
					);
				},
				409,
			],
		])("awards nothing when %s", async (_label, arrange, status) => {
			hoisted.txPendingFindUnique.mockResolvedValueOnce({
				authorSubject: "github:7",
			});
			arrange();

			const res = await request(app)
				.post("/locations")
				.set("Authorization", "Bearer admin-token_.e30.sig")
				.send(approval);

			expect(res.status).toBe(status);
			expect(hoisted.awardSuggestion).not.toHaveBeenCalled();
		});

		it("answers 500 when the database is down", async () => {
			hoisted.txPendingDeleteMany.mockRejectedValueOnce(databaseDown());
			const res = await request(app)
				.post("/locations")
				.set("Authorization", "Bearer admin-token_.e30.sig")
				.send(approval);
			expect(res.status).toBe(500);
			expect(JSON.stringify(res.body)).not.toContain("db.internal");
		});
	});

	describe("PATCH /locations", () => {
		beforeEach(() => {
			hoisted.jwtVerify.mockResolvedValue(adminToken);
		});

		it("answers 400 for a field.id that is not a positive integer", async () => {
			const res = await request(app)
				.patch("/locations")
				.set("Authorization", "Bearer admin-token_.e30.sig")
				.send({ field: { id: "x", type: "name", info: "New" } });
			expect(res.status).toBe(400);
			expect(hoisted.locationsUpdate).not.toHaveBeenCalled();
		});

		it("answers 404 for a location that does not exist", async () => {
			hoisted.locationsUpdate.mockRejectedValueOnce(prismaError("P2025"));
			const res = await request(app)
				.patch("/locations")
				.set("Authorization", "Bearer admin-token_.e30.sig")
				.send({ field: { id: 99, type: "name", info: "New" } });
			expect(res.status).toBe(404);
		});

		it("answers 409 when the new value makes a copy of another location", async () => {
			hoisted.locationsUpdate.mockRejectedValueOnce(prismaError("P2002"));
			const res = await request(app)
				.patch("/locations")
				.set("Authorization", "Bearer admin-token_.e30.sig")
				.send({ field: { id: 1, type: "name", info: "Other place" } });
			expect(res.status).toBe(409);
			expect(res.body).toEqual({
				message: "Error: Another location already has these values.",
			});
		});

		it("answers 500 when the database is down", async () => {
			hoisted.locationsUpdate.mockRejectedValueOnce(databaseDown());
			const res = await request(app)
				.patch("/locations")
				.set("Authorization", "Bearer admin-token_.e30.sig")
				.send({ field: { id: 1, type: "name", info: "New" } });
			expect(res.status).toBe(500);
		});
	});

	describe("DELETE /pending-locations/:id", () => {
		beforeEach(() => {
			hoisted.jwtVerify.mockResolvedValue(adminToken);
		});

		it("removes the pending row for an admin token", async () => {
			hoisted.pendingDelete.mockResolvedValueOnce({});
			const res = await request(app)
				.delete("/pending-locations/10")
				.set("Authorization", "Bearer admin-token_.e30.sig");
			expect(res.status).toBe(200);
			expect(hoisted.pendingDelete).toHaveBeenCalledWith({
				where: { id: 10 },
			});
		});

		it("answers 400 for an id that is not a positive integer", async () => {
			const res = await request(app)
				.delete("/pending-locations/abc")
				.set("Authorization", "Bearer admin-token_.e30.sig");
			expect(res.status).toBe(400);
			expect(hoisted.pendingDelete).not.toHaveBeenCalled();
		});

		it("answers 404 when the pending row is already gone", async () => {
			hoisted.pendingDelete.mockRejectedValueOnce(prismaError("P2025"));
			const res = await request(app)
				.delete("/pending-locations/10")
				.set("Authorization", "Bearer admin-token_.e30.sig");
			expect(res.status).toBe(404);
		});

		it("answers 500 when the database is down", async () => {
			hoisted.pendingDelete.mockRejectedValueOnce(databaseDown());
			const res = await request(app)
				.delete("/pending-locations/10")
				.set("Authorization", "Bearer admin-token_.e30.sig");
			expect(res.status).toBe(500);
			expect(JSON.stringify(res.body)).not.toContain("db.internal");
		});
	});
});

describe("malformed cookies", () => {
	it.each([
		["POST", "/auth/refresh", 401],
		["GET", "/auth/me", 401],
		["POST", "/auth/logout", 200],
	])(
		"%s %s answers %i and the process stays up with Cookie: a=%%",
		async (method, path, status) => {
			hoisted.verifyRefreshToken.mockResolvedValueOnce(null);
			const call =
				method === "GET"
					? request(app).get(path)
					: request(app).post(path);
			const res = await call.set("Cookie", "a=%; refresh=%E0%A4%A");
			expect(res.status).toBe(status);
			const health = await request(app).get("/");
			expect(health.status).toBe(200);
		},
	);

	it("POST /auth/refresh gives a new session once and refuses a token that the store does not give", async () => {
		// The logout case above queues a null that logout never reads.
		hoisted.verifyRefreshToken.mockReset();
		hoisted.verifyRefreshToken.mockResolvedValue({
			sub: "user-1",
			provider: "github",
		});
		hoisted.refreshRotate
			.mockResolvedValueOnce({ accountId: null })
			.mockResolvedValueOnce(null);

		const first = await request(app)
			.post("/auth/refresh")
			.send({ refresh_token: "old.e30.sig" });
		const second = await request(app)
			.post("/auth/refresh")
			.send({ refresh_token: "old.e30.sig" });

		expect(first.status).toBe(200);
		expect(first.body).toEqual({
			access_token: "mock-access-token",
			refresh_token: "mock-refresh-token",
		});
		expect(second.status).toBe(401);
		expect(second.body).toEqual({ message: "Refresh token revoked" });
		expect(hoisted.refreshRotate).toHaveBeenCalledTimes(2);
		expect(hoisted.refreshRotate).toHaveBeenCalledWith(
			"old.e30.sig",
			"mock-refresh-token",
			"user-1",
		);
		expect(hoisted.refreshSave).not.toHaveBeenCalled();
		hoisted.verifyRefreshToken.mockReset();
	});

	it("POST /auth/refresh gives no tokens when another path removed the account", async () => {
		hoisted.verifyRefreshToken.mockReset();
		hoisted.verifyRefreshToken.mockResolvedValue({ sub: "github:42" });
		hoisted.refreshRotate.mockRejectedValueOnce(
			Object.assign(new Error("Foreign key constraint violated"), {
				name: "PrismaClientKnownRequestError",
				code: "P2003",
			}),
		);

		const res = await request(app)
			.post("/auth/refresh")
			.send({ refresh_token: "old.e30.sig" });

		expect(res.status).toBe(401);
		expect(res.body).toEqual({ message: "Refresh token revoked" });
		hoisted.verifyRefreshToken.mockReset();
	});

	it("POST /auth/refresh gives no tokens and logs only the summary when the save fails", async () => {
		hoisted.verifyRefreshToken.mockReset();
		hoisted.verifyRefreshToken.mockResolvedValue({ sub: "github:42" });
		hoisted.refreshRotate.mockRejectedValueOnce(
			Object.assign(new Error("Can't reach db.internal:5432"), {
				name: "PrismaClientInitializationError",
				errorCode: "P1001",
			}),
		);

		const res = await request(app)
			.post("/auth/refresh")
			.send({ refresh_token: "old.e30.sig" });

		expect(res.status).toBe(500);
		expect(res.body).toEqual({ message: "Server error" });
		expect(res.body).not.toHaveProperty("access_token");
		expect(logText(loggerErrorSpy.mock.calls)).not.toContain("db.internal");
		hoisted.verifyRefreshToken.mockReset();
	});

	it.each([
		["admin", { sub: "admin", role: "admin", pwv: 0 }],
		["user", { sub: "github:1", role: "user" }],
	])(
		"POST /auth/refresh refuses a refresh token with role %s and revokes it",
		async (_role, payload) => {
			hoisted.verifyRefreshToken.mockReset();
			hoisted.verifyRefreshToken.mockResolvedValue(payload);

			const res = await request(app)
				.post("/auth/refresh")
				.send({ refresh_token: "old.e30.sig" });

			expect(res.status).toBe(401);
			expect(res.body).toEqual({ message: "Invalid refresh token" });
			expect(hoisted.refreshRevoke).toHaveBeenCalledWith("old.e30.sig");
			expect(hoisted.refreshRotate).not.toHaveBeenCalled();
			expect(hoisted.refreshSave).not.toHaveBeenCalled();
			expect(vi.mocked(createAccessToken)).not.toHaveBeenCalled();
			hoisted.verifyRefreshToken.mockReset();
		},
	);

	it("POST /auth/refresh refuses a refresh token without a string sub and revokes it", async () => {
		hoisted.verifyRefreshToken.mockReset();
		hoisted.verifyRefreshToken.mockResolvedValue({ name: "Ana" });

		const res = await request(app)
			.post("/auth/refresh")
			.send({ refresh_token: "old.e30.sig" });

		expect(res.status).toBe(401);
		expect(res.body).toEqual({ message: "Invalid refresh token" });
		expect(hoisted.refreshRevoke).toHaveBeenCalledWith("old.e30.sig");
		expect(hoisted.refreshRotate).not.toHaveBeenCalled();
		hoisted.verifyRefreshToken.mockReset();
	});

	it("POST /auth/refresh copies only the profile of the sign-in to the new tokens", async () => {
		const profile = {
			sub: "github:42",
			provider: "github",
			providerId: "42",
			name: "Ana",
			avatar_url: "https://avatars.example/42",
			email: "ana@example.com",
		};
		hoisted.verifyRefreshToken.mockReset();
		hoisted.verifyRefreshToken.mockResolvedValue({
			...profile,
			pwv: 1,
			jti: "old-jti",
			iat: 1,
			exp: 2,
		});
		hoisted.refreshRotate.mockResolvedValueOnce({ accountId: null });

		const res = await request(app)
			.post("/auth/refresh")
			.send({ refresh_token: "current.e30.sig" });

		expect(res.status).toBe(200);
		expect(res.headers["cache-control"]).toBe("no-store");
		expect(vi.mocked(createAccessToken)).toHaveBeenLastCalledWith(profile);
		expect(vi.mocked(createRefreshToken)).toHaveBeenLastCalledWith(profile);
		expect(hoisted.refreshRotate).toHaveBeenCalledWith(
			"current.e30.sig",
			"mock-refresh-token",
			"github:42",
		);
		hoisted.verifyRefreshToken.mockReset();
	});

	it("POST /auth/refresh answers 401 for a malformed refresh cookie", async () => {
		hoisted.verifyRefreshToken.mockResolvedValueOnce(null);
		const res = await request(app)
			.post("/auth/refresh")
			.set("Cookie", "refresh=%E0%A4%A");
		expect(res.status).toBe(401);
	});

	it("POST /pending-locations answers 401 for a malformed session cookie", async () => {
		hoisted.verifyRefreshToken.mockResolvedValueOnce(null);
		const res = await request(app)
			.post("/pending-locations")
			.set("Cookie", "refresh=%")
			.send({ name: "Place" });
		expect(res.status).toBe(401);
		expect(hoisted.pendingCreate).not.toHaveBeenCalled();
	});
});

describe("app error handler", () => {
	it("answers JSON 400 for a malformed JSON body", async () => {
		const res = await request(app)
			.post("/auth/refresh")
			.set("Content-Type", "application/json")
			.send('{"refresh_token": "secret-value"');
		expect(res.status).toBe(400);
		expect(res.type).toBe("application/json");
		expect(res.body).toEqual({ message: "Error: Invalid request." });
		expect(res.text).not.toContain("secret-value");
	});
});

describe("route registration", () => {
	type Handle = {
		stack?: Layer[];
		resetKey?: unknown;
		getKey?: unknown;
		constructor: { name: string };
	};
	type Layer = {
		name?: string;
		handle: Handle;
		route?: { path: string; stack: Layer[] };
	};

	// express-rate-limit wraps its own async middleware in a catch that calls
	// next(error). The limiter is the only function with resetKey and getKey.
	function isUnwrappedAsync(handle: Handle) {
		return (
			handle.constructor.name === "AsyncFunction" &&
			!(
				typeof handle.resetKey === "function" &&
				typeof handle.getKey === "function"
			)
		);
	}

	function asyncHandles(stack: Layer[], found: string[] = []): string[] {
		for (const layer of stack) {
			if (layer.route) {
				for (const inner of layer.route.stack) {
					if (isUnwrappedAsync(inner.handle))
						found.push(layer.route.path);
				}
			} else if (layer.handle.stack) {
				asyncHandles(layer.handle.stack, found);
			} else if (isUnwrappedAsync(layer.handle)) {
				found.push(`use: ${layer.name ?? "anonymous"}`);
			}
		}
		return found;
	}

	it("registers no async handler without asyncHandler", () => {
		// An async handler outside asyncHandler stops the process when it
		// rejects, because Express 4 does not catch a rejected promise.
		const router = (app as unknown as { _router: { stack: Layer[] } })
			._router;
		expect(router.stack.length).toBeGreaterThan(10);
		expect(asyncHandles(router.stack)).toEqual([]);
	});
});

describe("DELETE /pending-locations/:id with an id that is not plain digits", () => {
	it.each(["0x10", "1e3", "%205", "010"])(
		"answers 400 for %s",
		async (id) => {
			hoisted.jwtVerify.mockResolvedValue(adminToken);
			const res = await request(app)
				.delete(`/pending-locations/${id}`)
				.set("Authorization", "Bearer admin-token_.e30.sig");
			expect(res.status).toBe(400);
			expect(hoisted.pendingDelete).not.toHaveBeenCalled();
		},
	);
});

describe("session refresh rate limit", () => {
	it("blocks the 31st refresh of 1 address in 1 minute and not the other addresses", async () => {
		const previous = process.env.NODE_ENV;
		// The limiter skips requests in the test env.
		process.env.NODE_ENV = "development";
		try {
			const refresh = (ip: string) =>
				request(app)
					.post("/auth/refresh")
					.set("X-Forwarded-For", ip)
					.send({});

			for (let attempt = 0; attempt < 30; attempt++) {
				expect((await refresh("203.0.113.21")).status).toBe(401);
			}
			const blocked = await refresh("203.0.113.21");
			expect(blocked.status).toBe(429);
			expect(blocked.body).toEqual({
				message: "Too many requests. Try again later.",
			});
			expect((await refresh("203.0.113.22")).status).toBe(401);
		} finally {
			process.env.NODE_ENV = previous;
		}
	});
});

describe("client address behind Cloudflare and Render", () => {
	// The header shape of the Render log of 2026-12-27: client value, client
	// address from Cloudflare, Cloudflare address, Render proxy address.
	const header = (forged: string, client: string) =>
		`${forged},${client}, 172.71.234.25, 10.199.167.116`;

	it("keys the limit on the address from Cloudflare, not on the Render proxy or a forged value", async () => {
		const previous = process.env.NODE_ENV;
		process.env.NODE_ENV = "development";
		try {
			const refresh = (xff: string) =>
				request(app)
					.post("/auth/refresh")
					.set("X-Forwarded-For", xff)
					.send({});

			for (let attempt = 0; attempt < 30; attempt++) {
				const forged = `198.51.100.${attempt}`;
				expect(
					(await refresh(header(forged, "203.0.113.31"))).status,
				).toBe(401);
			}
			expect(
				(await refresh(header("198.51.100.99", "203.0.113.31"))).status,
			).toBe(429);
			// With "trust proxy 1" this client got the key 10.199.167.116 of the
			// 1st client and the answer 429.
			expect(
				(await refresh(header("198.51.100.1", "203.0.113.32"))).status,
			).toBe(401);
			expect(
				(
					await refresh(
						"203.0.113.33, 2606:4700:10::6816:1, 10.199.167.116",
					)
				).status,
			).toBe(401);
		} finally {
			process.env.NODE_ENV = previous;
		}
	});

	it("keys a Cloudflare Worker on its own address, not on the value it puts on the left", async () => {
		const previous = process.env.NODE_ENV;
		process.env.NODE_ENV = "development";
		try {
			const refresh = (forged: string) =>
				request(app)
					.post("/auth/refresh")
					.set(
						"X-Forwarded-For",
						header(forged, "2a06:98c0:3600::103"),
					)
					.send({});

			for (let attempt = 0; attempt < 30; attempt++) {
				expect((await refresh(`198.51.100.${attempt}`)).status).toBe(
					401,
				);
			}
			expect((await refresh("198.51.100.99")).status).toBe(429);
		} finally {
			process.env.NODE_ENV = previous;
		}
	});

	it("keys a request without Cloudflare on the address that the Render edge saw", async () => {
		const previous = process.env.NODE_ENV;
		process.env.NODE_ENV = "development";
		try {
			const refresh = (forged: string) =>
				request(app)
					.post("/auth/refresh")
					.set(
						"X-Forwarded-For",
						`${forged}, 2606:4700:10::6816:2, 203.0.113.41, 10.199.167.116`,
					)
					.send({});

			for (let attempt = 0; attempt < 30; attempt++) {
				expect((await refresh(`198.51.100.${attempt}`)).status).toBe(
					401,
				);
			}
			expect((await refresh("198.51.100.99")).status).toBe(429);
		} finally {
			process.env.NODE_ENV = previous;
		}
	});
});

describe("admin sign-in rate limit", () => {
	it("blocks the 11th failed sign-in of 1 client and not the other clients", async () => {
		const previous = process.env.NODE_ENV;
		// The limiter skips requests in the test env.
		process.env.NODE_ENV = "development";
		try {
			hoisted.findUnique.mockResolvedValue(null);
			const signIn = (ip: string) =>
				request(app)
					.post("/admin-users/authenticate")
					.set("X-Forwarded-For", ip)
					.send({ username: "nobody", password: "wrong" });

			for (let attempt = 0; attempt < 10; attempt++) {
				expect((await signIn("203.0.113.7")).status).toBe(401);
			}
			const blocked = await signIn("203.0.113.7");
			expect(blocked.status).toBe(429);
			expect(blocked.body).toEqual({
				message: "Too many requests. Try again later.",
			});
			// Without trust proxy, req.ip is the address of the Render proxy,
			// and this client would share the bucket of the first one.
			expect((await signIn("203.0.113.8")).status).toBe(401);
		} finally {
			process.env.NODE_ENV = previous;
		}
	});
});

describe("POST /pending-locations body, duplicates and limits", () => {
	const valid = {
		name: "Cozinha Solidária",
		type: "solidarity-kitchen",
		address: "Rua A, 10",
		contact: "(47) 99999-0000",
		coords: { latitude: -26.9, longitude: -49.07 },
	};

	function suggest(body: object, ip = "203.0.113.10") {
		return request(app)
			.post("/pending-locations")
			.set("X-Forwarded-For", ip)
			.set("Authorization", "Bearer token___.e30.sig")
			.send({ ...body, provider: "github" });
	}

	function suggestAsAuthor(body: object) {
		hoisted.verifyRefreshToken.mockResolvedValue({ sub: "github:1" });
		return request(app)
			.post("/pending-locations")
			.set("Cookie", "refresh=session-token")
			.send(body);
	}

	beforeEach(() => {
		hoisted.validateGithubToken.mockResolvedValue(200);
		hoisted.pendingCreate.mockResolvedValue({ id: 30 });
	});

	it.each([
		["no name", { ...valid, name: undefined }],
		["a blank name", { ...valid, name: "   " }],
		["a name of 201 characters", { ...valid, name: "n".repeat(201) }],
		["a name that is not text", { ...valid, name: 12 }],
		["an unknown type", { ...valid, type: "park" }],
		[
			"an address of 501 characters",
			{ ...valid, address: "a".repeat(501) },
		],
		["a contact of 61 characters", { ...valid, contact: "5".repeat(61) }],
		["no coords", { ...valid, coords: undefined }],
		[
			"a latitude as text",
			{ ...valid, coords: { latitude: "-26.9", longitude: -49 } },
		],
		[
			"a latitude of 91",
			{ ...valid, coords: { latitude: 91, longitude: -49 } },
		],
		[
			"a longitude of -181",
			{ ...valid, coords: { latitude: -26.9, longitude: -181 } },
		],
		["coords as a list", { ...valid, coords: [-26.9, -49] }],
		[
			"the point (0, 0)",
			{ ...valid, coords: { latitude: 0, longitude: 0 } },
		],
	])("answers 400 and stores nothing for %s", async (_label, body) => {
		const res = await suggest(body);

		expect(res.status).toBe(400);
		expect(hoisted.pendingCreate).not.toHaveBeenCalled();
		expect(hoisted.locationsFindMany).not.toHaveBeenCalled();
		expect(hoisted.validateGithubToken).not.toHaveBeenCalled();
	});

	it("accepts the longest texts and an empty contact", async () => {
		const res = await suggest({
			...valid,
			name: "n".repeat(200),
			address: "a".repeat(500),
			contact: "",
		});

		expect(res.status).toBe(200);
		expect(hoisted.pendingCreate).toHaveBeenCalledTimes(1);
	});

	it("stores the trimmed texts and only the latitude and the longitude", async () => {
		const res = await suggest({
			...valid,
			name: "  Cozinha Solidária ",
			coords: { latitude: -26.9, longitude: -49.07, zoom: 12 },
		});

		expect(res.status).toBe(200);
		const { data } = hoisted.pendingCreate.mock.calls[0][0];
		expect(data.name).toBe("Cozinha Solidária");
		expect(data.coords).toEqual({ latitude: -26.9, longitude: -49.07 });
	});

	it("answers 409 when a published place stores the same coords as text", async () => {
		hoisted.locationsFindMany.mockResolvedValue([
			{ coords: { latitude: "-26.90", longitude: "-49.070" } },
		]);

		const res = await suggest(valid);

		expect(res.status).toBe(409);
		expect(res.body).toEqual({
			message: "Error: This location is already on the map.",
		});
		expect(hoisted.locationsFindMany).toHaveBeenCalledWith({
			where: { name: valid.name, address: valid.address },
			select: { coords: true },
		});
		expect(hoisted.pendingCreate).not.toHaveBeenCalled();
	});

	it("stores the suggestion when the published place has other coords", async () => {
		hoisted.locationsFindMany.mockResolvedValue([
			{ coords: { latitude: "-26.9001", longitude: "-49.07" } },
		]);

		const res = await suggest(valid);

		expect(res.status).toBe(200);
		expect(hoisted.pendingCreate).toHaveBeenCalledTimes(1);
	});

	it.each([
		["on the equator", { latitude: 0, longitude: -49.07 }],
		["on the prime meridian", { latitude: -26.9, longitude: 0 }],
	])("stores a point %s", async (_label, coords) => {
		const res = await suggest({ ...valid, coords });

		expect(res.status).toBe(200);
		expect(hoisted.pendingCreate).toHaveBeenCalledTimes(1);
	});

	it.each([
		["a token", (body: object) => suggest(body)],
		["a session", (body: object) => suggestAsAuthor(body)],
	])(
		"gives the same answer to a new suggestion and to a queued copy, with %s",
		async (_label, send) => {
			const fresh = await send(valid);
			hoisted.pendingCreate.mockRejectedValueOnce(prismaError("P2002"));
			const copy = await send(valid);

			expect(fresh.status).toBe(200);
			expect(copy.status).toBe(200);
			expect(copy.body).toEqual(fresh.body);
			expect(fresh.body).toEqual({
				message: "Pending Location successfully created!",
			});
		},
	);

	it("checks the published places inside the transaction of the author", async () => {
		hoisted.locationsFindMany.mockResolvedValue([
			{ coords: { latitude: -26.9, longitude: -49.07 } },
		]);

		const res = await suggestAsAuthor(valid);

		expect(res.status).toBe(409);
		expect(hoisted.lockSubject).toHaveBeenCalled();
		expect(hoisted.pendingCreate).not.toHaveBeenCalled();
	});

	it("answers 429 when the author has 50 suggestions that wait for review", async () => {
		hoisted.txPendingCount.mockResolvedValue(50);

		const res = await suggestAsAuthor(valid);

		expect(res.status).toBe(429);
		expect(hoisted.txPendingCount).toHaveBeenCalledWith({
			where: { authorSubject: "github:1" },
		});
		expect(hoisted.lockSubject.mock.invocationCallOrder[0]).toBeLessThan(
			hoisted.txPendingCount.mock.invocationCallOrder[0],
		);
		expect(hoisted.pendingCreate).not.toHaveBeenCalled();
	});

	it("stores the 50th suggestion of the author", async () => {
		hoisted.txPendingCount.mockResolvedValue(49);

		const res = await suggestAsAuthor(valid);

		expect(res.status).toBe(200);
		expect(hoisted.pendingCreate).toHaveBeenCalledTimes(1);
	});

	it("limits 1 address to 20 suggestions an hour, before the token check", async () => {
		// The limiters skip requests in the test env.
		vi.stubEnv("NODE_ENV", "development");
		try {
			for (let n = 0; n < 20; n++) {
				expect((await suggest(valid, "198.51.100.77")).status).toBe(
					200,
				);
			}
			const blocked = await suggest(valid, "198.51.100.77");
			expect(blocked.status).toBe(429);
			expect(hoisted.validateGithubToken).toHaveBeenCalledTimes(20);

			expect((await suggest(valid, "198.51.100.78")).status).toBe(200);
		} finally {
			vi.unstubAllEnvs();
		}
	});
});
