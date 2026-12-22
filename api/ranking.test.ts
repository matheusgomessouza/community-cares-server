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
	return {
		userFindUnique: vi.fn(),
		adminFind: vi.fn(),
		rowsOfMonth: vi.fn(),
		lastConsent: vi.fn(),
		setNickname: vi.fn(),
		setConsent: vi.fn(),
		resetNickname: vi.fn(),
		versions: new Set<string>(),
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
		user = { findUnique: hoisted.userFindUnique };
	},
}));

vi.mock("api/repositories/admin-users-repository.js", () => ({
	AdminUsersRepository: class {
		findByUsername = hoisted.adminFind;
	},
}));

vi.mock("api/lib/legal-versions.js", async (importOriginal) => ({
	...(await importOriginal<typeof import("api/lib/legal-versions.js")>()),
	RANKING_TEXT_VERSIONS: hoisted.versions,
}));

vi.mock("api/repositories/ranking-repository.js", async (importOriginal) => ({
	...(await importOriginal<
		typeof import("api/repositories/ranking-repository.js")
	>()),
	RankingRepository: class {
		rowsOfMonth = hoisted.rowsOfMonth;
		lastConsent = hoisted.lastConsent;
		setNickname = hoisted.setNickname;
		setConsent = hoisted.setConsent;
		resetNickname = hoisted.resetNickname;
	},
}));

import { logger } from "api/lib/logger.js";
import { AccountGoneError } from "api/repositories/achievements-repository.js";
import {
	AccountTooNewError,
	NicknameRequiredError,
	NicknameTakenError,
	NicknameTooSoonError,
} from "api/repositories/ranking-repository.js";
import { createAccessToken } from "api/services/auth-tokens.js";

const account = {
	id: "user-1",
	provider: "github",
	providerUserId: "12345",
	adultConfirmedOn: new Date("2026-12-19T00:00:00.000Z"),
	adultTextVersion: "2026-12-19",
	rankingEligibleOn: new Date("2026-11-01T00:00:00.000Z"),
	approvedSuggestions: 0,
	filterUseOn: null,
	filterUseCount: 0,
	nickname: "Ana_Maria",
	nicknameKey: "ana_maria",
	nicknameSetOn: new Date("2026-12-10T00:00:00.000Z"),
	rankingOptIn: true,
};

let app: Express;

beforeAll(async () => {
	app = (await import("./index.js")).app;
});

beforeEach(() => {
	vi.clearAllMocks();
	hoisted.versions.clear();
	hoisted.versions.add("2027-01-10");
	hoisted.userFindUnique.mockImplementation(
		async ({ where }: { where: { provider_providerUserId?: object } }) =>
			JSON.stringify(where.provider_providerUserId) ===
			JSON.stringify({ provider: "github", providerUserId: "12345" })
				? account
				: null,
	);
	hoisted.adminFind.mockImplementation(async (username: string) =>
		username === "owner"
			? { name: "Owner", username: "owner", passwordChangedAt: null }
			: null,
	);
	hoisted.rowsOfMonth.mockResolvedValue([]);
	hoisted.lastConsent.mockResolvedValue({
		optIn: true,
		textVersion: "2027-01-10",
	});
	hoisted.setNickname.mockResolvedValue({
		nickname: "Bia",
		setOn: new Date("2026-12-21T00:00:00.000Z"),
	});
	hoisted.setConsent.mockResolvedValue(undefined);
	hoisted.resetNickname.mockResolvedValue(true);
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

const user = async () =>
	`Bearer ${await createAccessToken({ sub: "github:12345" })}`;

const admin = async (sub = "owner") =>
	`Bearer ${await new jose.SignJWT({ sub, role: "admin", pwv: 0 })
		.setProtectedHeader({ alg: "HS256", typ: "at+jwt" })
		.setIssuedAt()
		.setExpirationTime("15m")
		.sign(new TextEncoder().encode("test-secret"))}`;

describe("GET /me/ranking", () => {
	it("returns the settings and the current and previous Brazilian month", async () => {
		// 01:30 UTC on 1 January is still 31 December in Brazil.
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date("2027-01-01T01:30:00.000Z"));
		const rows = [1, 2, 3, 4, 5].map((n) => ({
			userId: n === 1 ? "user-1" : `other-${n}`,
			achievement: "welcome",
			unlockedOn: new Date(`2026-12-0${n}T00:00:00.000Z`),
			nickname: `nick${n}`,
			nicknameKey: `nick${n}`,
		}));
		hoisted.rowsOfMonth
			.mockResolvedValueOnce(rows)
			.mockResolvedValueOnce([]);

		const res = await request(app)
			.get("/me/ranking")
			.set("Authorization", await user());

		expect(res.status).toBe(200);
		expect(res.headers["cache-control"]).toBe("no-store");
		expect(res.body.minimumUsers).toBe(5);
		expect(res.body.profile).toEqual({
			optIn: true,
			nickname: "Ana_Maria",
			nicknameChangeOn: "2027-01-09",
			eligibleOn: "2026-11-01",
			textVersion: "2027-01-10",
		});
		expect(res.body.months.map((m: { month: string }) => m.month)).toEqual([
			"2026-12",
			"2026-11",
		]);
		expect(res.body.months[0].available).toBe(true);
		expect(res.body.months[0].me).toEqual({ position: 1, points: 10 });
		expect(res.body.months[0].top).toHaveLength(5);
		expect(JSON.stringify(res.body)).not.toMatch(/user-1|other-|userId/);
		expect(res.body.months[1]).toEqual({
			month: "2026-11",
			available: false,
			top: [],
			me: null,
		});
		const today = new Date("2026-12-31T00:00:00.000Z");
		expect(hoisted.rowsOfMonth).toHaveBeenNthCalledWith(
			1,
			{
				month: "2026-12",
				start: new Date("2026-12-01T00:00:00.000Z"),
				end: new Date("2027-01-01T00:00:00.000Z"),
			},
			today,
		);
		expect(hoisted.rowsOfMonth).toHaveBeenNthCalledWith(
			2,
			expect.objectContaining({ month: "2026-11" }),
			today,
		);
	});

	it("shows no text version when the last consent is an opt-out", async () => {
		hoisted.lastConsent.mockResolvedValueOnce({
			optIn: false,
			textVersion: "2027-01-10",
		});
		const res = await request(app)
			.get("/me/ranking")
			.set("Authorization", await user());
		expect(res.body.profile.textVersion).toBeNull();
	});

	it("refuses a request without a valid access token", async () => {
		const res = await request(app).get("/me/ranking");
		expect(res.status).toBe(401);
		expect(hoisted.rowsOfMonth).not.toHaveBeenCalled();
	});

	it("logs the database summary only when the read fails", async () => {
		const error = vi.spyOn(logger, "error").mockImplementation(() => {});
		hoisted.rowsOfMonth.mockRejectedValueOnce(
			Object.assign(new Error("Can't reach db.internal:5432"), {
				name: "PrismaClientInitializationError",
				errorCode: "P1001",
			}),
		);
		const res = await request(app)
			.get("/me/ranking")
			.set("Authorization", await user());
		expect(res.status).toBe(500);
		expect(error).toHaveBeenCalledWith(
			{ db: { name: "PrismaClientInitializationError", code: "P1001" } },
			"GET /me/ranking failed",
		);
	});
});

describe("PUT /me/nickname", () => {
	it("saves the NFKC nickname with its key and gives the next change date", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date("2026-12-21T15:00:00.000Z"));
		const res = await request(app)
			.put("/me/nickname")
			.set("Authorization", await user())
			.send({ nickname: " Ｂｉａ " });

		expect(res.status).toBe(200);
		expect(res.body).toEqual({
			nickname: "Bia",
			nicknameChangeOn: "2027-01-20",
		});
		expect(hoisted.setNickname).toHaveBeenCalledWith(
			"user-1",
			"github:12345",
			"Bia",
			"bia",
		);
	});

	it.each([
		["nickname_invalid", "ab"],
		["nickname_invalid", undefined],
		["nickname_not_allowed", "Admin"],
		["nickname_not_allowed", "porra"],
	])("answers 400 %s and saves nothing for %s", async (code, nickname) => {
		const res = await request(app)
			.put("/me/nickname")
			.set("Authorization", await user())
			.send({ nickname });
		expect(res.status).toBe(400);
		expect(res.body.code).toBe(code);
		expect(hoisted.setNickname).not.toHaveBeenCalled();
	});

	it("answers 409 when another user has the nickname", async () => {
		hoisted.setNickname.mockRejectedValueOnce(new NicknameTakenError());
		const res = await request(app)
			.put("/me/nickname")
			.set("Authorization", await user())
			.send({ nickname: "Bia" });
		expect(res.status).toBe(409);
		expect(res.body.code).toBe("nickname_taken");
	});

	it("answers 409 with the date of the next change inside the 30 days", async () => {
		hoisted.setNickname.mockRejectedValueOnce(
			new NicknameTooSoonError(new Date("2027-01-09T00:00:00.000Z")),
		);
		const res = await request(app)
			.put("/me/nickname")
			.set("Authorization", await user())
			.send({ nickname: "Bia" });
		expect(res.status).toBe(409);
		expect(res.body).toMatchObject({
			code: "nickname_change_too_soon",
			nicknameChangeOn: "2027-01-09",
		});
	});

	it("answers 403 when DELETE /me removed the account first", async () => {
		hoisted.setNickname.mockRejectedValueOnce(new AccountGoneError());
		const res = await request(app)
			.put("/me/nickname")
			.set("Authorization", await user())
			.send({ nickname: "Bia" });
		expect(res.status).toBe(403);
		expect(res.body.code).toBe("adult_confirmation_required");
	});

	// The request line of pino-http also reaches logger.error with the raw
	// req object; http-log.test.ts checks that the written line has no body.
	it("logs the database summary only, with no nickname", async () => {
		const error = vi.spyOn(logger, "error").mockImplementation(() => {});
		hoisted.setNickname.mockRejectedValueOnce(
			Object.assign(new Error("Unique constraint failed: Zebra_Unica"), {
				name: "PrismaClientKnownRequestError",
				code: "P2034",
			}),
		);
		const res = await request(app)
			.put("/me/nickname")
			.set("Authorization", await user())
			.send({ nickname: "Zebra_Unica" });
		expect(res.status).toBe(500);
		expect(error).toHaveBeenCalledWith(
			{ db: { name: "PrismaClientKnownRequestError", code: "P2034" } },
			"PUT /me/nickname failed",
		);
	});
});

describe("PUT /me/ranking/consent", () => {
	it("records the opt-in with the text version", async () => {
		const res = await request(app)
			.put("/me/ranking/consent")
			.set("Authorization", await user())
			.send({ opt_in: true, text_version: "2027-01-10" });
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ optIn: true });
		expect(hoisted.setConsent).toHaveBeenCalledWith(
			"user-1",
			"github:12345",
			true,
			"2027-01-10",
		);
	});

	it("records the opt-out", async () => {
		const res = await request(app)
			.put("/me/ranking/consent")
			.set("Authorization", await user())
			.send({ opt_in: false, text_version: "2027-01-10" });
		expect(res.status).toBe(200);
		expect(hoisted.setConsent).toHaveBeenCalledWith(
			"user-1",
			"github:12345",
			false,
			"2027-01-10",
		);
	});

	it.each([
		[{ opt_in: "true", text_version: "2027-01-10" }, undefined],
		[{ opt_in: true }, "ranking_text_version_unknown"],
		[
			{ opt_in: true, text_version: "1999-01-01" },
			"ranking_text_version_unknown",
		],
	])("answers 400 for %j", async (body, code) => {
		const res = await request(app)
			.put("/me/ranking/consent")
			.set("Authorization", await user())
			.send(body);
		expect(res.status).toBe(400);
		expect(res.body.code).toBe(code);
		expect(hoisted.setConsent).not.toHaveBeenCalled();
	});

	it("refuses every opt-in while the ranking text has no version", async () => {
		hoisted.versions.clear();
		const res = await request(app)
			.put("/me/ranking/consent")
			.set("Authorization", await user())
			.send({ opt_in: true, text_version: "2027-01-10" });
		expect(res.status).toBe(400);
		expect(hoisted.setConsent).not.toHaveBeenCalled();
	});

	it.each([
		["an unknown text version", { text_version: "2099-01-01" }],
		["no text version", {}],
		["a text version that is not a string", { text_version: 7 }],
	])("lets the user opt out with %s", async (_case, body) => {
		hoisted.versions.clear();
		const res = await request(app)
			.put("/me/ranking/consent")
			.set("Authorization", await user())
			.send({ opt_in: false, ...body });
		expect(res.status).toBe(200);
		expect(hoisted.setConsent).toHaveBeenCalledWith(
			"user-1",
			"github:12345",
			false,
			null,
		);
	});

	it("answers 409 without a nickname", async () => {
		hoisted.setConsent.mockRejectedValueOnce(new NicknameRequiredError());
		const res = await request(app)
			.put("/me/ranking/consent")
			.set("Authorization", await user())
			.send({ opt_in: true, text_version: "2027-01-10" });
		expect(res.status).toBe(409);
		expect(res.body.code).toBe("nickname_required");
	});

	it("answers 409 with the eligible date for a young GitHub account", async () => {
		hoisted.setConsent.mockRejectedValueOnce(
			new AccountTooNewError(new Date("2027-02-01T00:00:00.000Z")),
		);
		const res = await request(app)
			.put("/me/ranking/consent")
			.set("Authorization", await user())
			.send({ opt_in: true, text_version: "2027-01-10" });
		expect(res.status).toBe(409);
		expect(res.body).toMatchObject({
			code: "ranking_account_too_new",
			eligibleOn: "2027-02-01",
		});
	});
});

describe("RANKING_TEXT_VERSIONS in production", () => {
	it("accepts only the consent text approved on 2026-12-22", async () => {
		const actual = await vi.importActual<
			typeof import("api/lib/legal-versions.js")
		>("api/lib/legal-versions.js");
		expect([...actual.RANKING_TEXT_VERSIONS]).toEqual(["2026-12-22"]);
	});
});

describe("POST /nicknames/reset", () => {
	it("removes the nickname by its key and logs the admin only", async () => {
		const info = vi.spyOn(logger, "info").mockImplementation(() => {});
		const res = await request(app)
			.post("/nicknames/reset")
			.set("Authorization", await admin())
			.send({ nickname: " ＡＮＡ_Maria " });
		expect(res.status).toBe(204);
		expect(res.headers["cache-control"]).toBe("no-store");
		expect(hoisted.resetNickname).toHaveBeenCalledWith("ana_maria");
		const reset = info.mock.calls.filter(
			([, message]) => message === "Nickname reset",
		);
		expect(reset).toEqual([[{ admin: "owner" }, "Nickname reset"]]);
	});

	it("answers 404 when no user has the nickname", async () => {
		hoisted.resetNickname.mockResolvedValueOnce(false);
		const res = await request(app)
			.post("/nicknames/reset")
			.set("Authorization", await admin())
			.send({ nickname: "Nobody" });
		expect(res.status).toBe(404);
	});

	it("answers 400 without a nickname", async () => {
		const res = await request(app)
			.post("/nicknames/reset")
			.set("Authorization", await admin())
			.send({});
		expect(res.status).toBe(400);
		expect(hoisted.resetNickname).not.toHaveBeenCalled();
	});

	it.each([
		["no token", undefined, 401],
		["a user token", "user", 403],
		["a token of a removed admin", "gone", 401],
	])("refuses %s", async (_case, who, status) => {
		const req = request(app).post("/nicknames/reset");
		if (who === "user") req.set("Authorization", await user());
		if (who === "gone") req.set("Authorization", await admin("gone"));
		const res = await req.send({ nickname: "Ana_Maria" });
		expect(res.status).toBe(status);
		expect(hoisted.resetNickname).not.toHaveBeenCalled();
	});
});
