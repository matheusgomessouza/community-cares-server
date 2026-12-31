import { beforeEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => {
	process.env.AUTH_SECRET_KEY = "test-secret";
	return {
		fetch: vi.fn(),
		exchangeCodeGithub: vi.fn(),
		getToken: vi.fn(),
		logged: [] as string[],
	};
});

vi.mock("env.js", () => ({
	envs: {
		FRONTEND_ORIGIN: "http://localhost:3000",
		GOOGLE_CLIENT_ID: "google-client",
		GOOGLE_SECRET: "google-secret",
		GOOGLE_REDIRECT_URI: "http://localhost/callback",
	},
}));
vi.mock("api/lib/github.js", () => ({
	exchangeCodeGithub: hoisted.exchangeCodeGithub,
}));
vi.mock("google-auth-library", () => ({
	OAuth2Client: class {
		getToken = hoisted.getToken;
	},
}));
vi.mock("@prisma/client", () => ({ PrismaClient: class {} }));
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

import { UsersController } from "api/controllers/users-controller.js";
import { providerCode } from "api/lib/provider-log.js";

const NAME = "Ana Profile Souza";
const EMAIL = "ana.profile@example.com";
const LOGIN = "ana-profile-login";
const USER_ID = "4242424";
const SECRET = "ghr_SECRET_TOKEN_123";
const profile = JSON.stringify({
	id: 7,
	name: NAME,
	login: LOGIN,
	email: EMAIL,
});

function reply(status: number, text: string) {
	return {
		ok: status >= 200 && status < 300,
		status,
		statusText: status === 200 ? "OK" : "Error",
		headers: {
			get: (name: string) =>
				name === "content-type" ? "application/json" : null,
		},
		text: async () => text,
	};
}

function logLines() {
	return hoisted.logged.map(
		(line) => JSON.parse(line) as Record<string, unknown>,
	);
}

function expectNoProfile() {
	const all = hoisted.logged.join("\n");
	expect(all).not.toContain(NAME);
	expect(all).not.toContain(EMAIL);
	expect(all).not.toContain(LOGIN);
	// A JSON.parse error quotes the first 10 characters of the text.
	expect(all).not.toContain(EMAIL.slice(0, 10));
	expect(all).not.toContain(USER_ID);
	expect(all).not.toContain(SECRET.slice(0, 10));
}

const controller = new UsersController();

beforeEach(() => {
	hoisted.fetch.mockReset();
	hoisted.exchangeCodeGithub.mockReset();
	hoisted.getToken.mockReset();
	hoisted.logged.length = 0;
});

// A provider answer can hold the name, the e-mail, a token or the user id of
// the person who signs in. The log keeps the status and an error code, never
// the answer or a free text.
describe("provider answers in the sign-in log", () => {
	it("logs the GitHub status, not the /user answer or its message", async () => {
		hoisted.fetch.mockResolvedValueOnce(
			reply(
				403,
				JSON.stringify({
					message: `API rate limit exceeded for user ID ${USER_ID}.`,
					name: NAME,
					email: EMAIL,
					login: LOGIN,
				}),
			),
		);

		await expect(controller.fetchGithubProfile("token")).rejects.toThrow(
			"Failed to fetch GitHub user profile",
		);

		expectNoProfile();
		expect(hoisted.logged.join("\n")).not.toContain("rate limit");
		expect(logLines()[0]).toMatchObject({ status: 403 });
	});

	it("logs only the size of a /user answer that is not JSON", async () => {
		hoisted.fetch.mockResolvedValueOnce(reply(200, `${EMAIL} ${profile}`));

		await expect(controller.fetchGithubProfile("token")).rejects.toThrow(
			"Failed to parse GitHub user profile",
		);

		expectNoProfile();
		expect(logLines()[0]).toMatchObject({
			status: 200,
			contentType: "application/json",
		});
	});

	it.each([
		["not JSON", reply(200, `${EMAIL} is not JSON`)],
		[
			"not a list",
			reply(200, JSON.stringify({ email: EMAIL, primary: true })),
		],
		[
			"refused",
			reply(403, JSON.stringify([{ email: EMAIL, primary: true }])),
		],
	])(
		"keeps the /user/emails answer out of the log when it is %s",
		async (_case, emails) => {
			hoisted.fetch
				.mockResolvedValueOnce(
					reply(
						200,
						JSON.stringify({ id: 7, name: NAME, login: LOGIN }),
					),
				)
				.mockResolvedValueOnce(emails);

			await expect(
				controller.fetchGithubProfile("token"),
			).resolves.toMatchObject({
				providerId: "7",
			});

			expectNoProfile();
			expect(hoisted.logged).toHaveLength(1);
		},
	);

	it("logs the Google status and error code, not the People API answer", async () => {
		hoisted.fetch.mockResolvedValueOnce(
			reply(
				401,
				JSON.stringify({
					error: {
						code: 401,
						message: `Request had invalid credentials for ${EMAIL}`,
						status: "UNAUTHENTICATED",
					},
					names: [{ displayName: NAME }],
					emailAddresses: [{ value: EMAIL }],
				}),
			),
		);

		await expect(
			controller.fetchGoogleProfile({ access_token: "token" }),
		).rejects.toThrow("Failed to fetch Google profile");

		expectNoProfile();
		expect(logLines()[0]).toMatchObject({
			status: 401,
			code: "UNAUTHENTICATED",
		});
	});

	it("logs only the size of a People API answer that is not JSON", async () => {
		hoisted.fetch.mockResolvedValueOnce(reply(200, `${EMAIL} ${NAME}`));

		await expect(
			controller.fetchGoogleProfile({ access_token: "token" }),
		).rejects.toThrow("Failed to parse Google profile");

		expectNoProfile();
	});

	// The message of a JSON.parse error quotes the start of the text.
	it("keeps the id_token payload out of the log", async () => {
		const payload = Buffer.from(`${EMAIL} ${NAME}`).toString("base64url");

		await expect(
			controller.fetchGoogleProfile({
				id_token: `header.${payload}.signature`,
			}),
		).rejects.toThrow("Failed to decode Google id_token");

		expectNoProfile();
		expect(logLines()[0]).toMatchObject({
			msg: "Failed to decode Google id_token",
		});
	});

	it("logs only the OAuth error code when GitHub gives no access token", async () => {
		hoisted.exchangeCodeGithub.mockResolvedValueOnce({
			error: "bad_verification_code",
			error_description: `The code of user ID ${USER_ID} is incorrect`,
			refresh_token: SECRET,
		});
		const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };

		await controller.authenticateWithGitHub(
			{
				body: {
					code: "code",
					env: "mobile",
					adult_confirmed: true,
					adult_text_version: "2026-12-19",
				},
			} as never,
			res as never,
		);

		expect(res.status).toHaveBeenCalledWith(500);
		expectNoProfile();
		expect(logLines()[0]).toMatchObject({ code: "bad_verification_code" });
	});

	// google-auth-library rejects with a GaxiosError, which carries the
	// request and the answer of Google as fields.
	it("logs only the status and the code of a Google token error", async () => {
		const { exchangeCodeGoogle } = await import("api/lib/google.js");
		hoisted.getToken.mockRejectedValueOnce(
			Object.assign(new Error("invalid_grant"), {
				name: "GaxiosError",
				status: 400,
				config: { data: `code=${SECRET}` },
				response: {
					status: 400,
					data: {
						error: "invalid_grant",
						error_description: `Bad code for ${EMAIL}`,
					},
				},
			}),
		);

		await expect(exchangeCodeGoogle("code")).resolves.toBeUndefined();

		expectNoProfile();
		expect(logLines()[0]).toMatchObject({
			errorName: "GaxiosError",
			status: 400,
			code: "invalid_grant",
		});
	});

	it.each([
		["a free text", { error: `rate limit for user ID ${USER_ID}` }],
		["a nested free text", { error: { status: `user ${USER_ID}` } }],
		["a message", { message: "Bad credentials" }],
	])("keeps no error code from %s", (_case, json) => {
		expect(providerCode(json)).toBeUndefined();
	});
});
