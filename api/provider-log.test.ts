import { beforeEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => {
	process.env.AUTH_SECRET_KEY = "test-secret";
	return { fetch: vi.fn(), logged: [] as string[] };
});

vi.mock("env.js", () => ({
	envs: { FRONTEND_ORIGIN: "http://localhost:3000" },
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

const NAME = "Ana Profile Souza";
const EMAIL = "ana.profile@example.com";
const LOGIN = "ana-profile-login";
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
}

const controller = new UsersController();

beforeEach(() => {
	hoisted.fetch.mockReset();
	hoisted.logged.length = 0;
});

// A provider answer can hold the name and the e-mail of the person who signs
// in. The log keeps the status and the provider message, never the answer.
describe("provider answers in the sign-in log", () => {
	it("logs the GitHub status and message, not the /user answer", async () => {
		hoisted.fetch.mockResolvedValueOnce(
			reply(
				401,
				JSON.stringify({
					message: "Bad credentials",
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
		expect(logLines()[0]).toMatchObject({
			status: 401,
			message: "Bad credentials",
		});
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

	it("logs the Google status and message, not the People API answer", async () => {
		hoisted.fetch.mockResolvedValueOnce(
			reply(
				401,
				JSON.stringify({
					error: {
						code: 401,
						message: "Request had invalid credentials",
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
			message: "Request had invalid credentials",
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
});
