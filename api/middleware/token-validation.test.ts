import { beforeEach, describe, expect, it, vi } from "vitest";
// gaxios is the HTTP client of google-auth-library. The test builds the real
// error class, so the log sees the same fields as in production.
import { GaxiosError } from "gaxios";

const hoisted = vi.hoisted(() => ({
	getTokenInfo: vi.fn(),
	logged: [] as string[],
}));

vi.mock("env.js", () => ({ envs: {} }));
vi.mock("google-auth-library", () => ({
	OAuth2Client: class {
		getTokenInfo = hoisted.getTokenInfo;
	},
}));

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

import { validateGoogleToken } from "api/middleware/token-validation.js";

const TOKEN = "ya29.SECRET_ACCESS_TOKEN";
const EMAIL = "ana.profile@example.com";

beforeEach(() => {
	hoisted.getTokenInfo.mockReset();
	hoisted.logged.length = 0;
});

// The upload routes check a Google token here. A refused token comes back as
// a GaxiosError with the request (the token in the Authorization header) and
// the answer of Google.
describe("validateGoogleToken log", () => {
	it("logs only the name, the status and the code of a refused token", async () => {
		hoisted.getTokenInfo.mockRejectedValueOnce(
			new GaxiosError(
				"invalid_token",
				{
					url: "https://oauth2.googleapis.com/tokeninfo",
					headers: { Authorization: `Bearer ${TOKEN}` },
				},
				{
					status: 400,
					statusText: "Bad Request",
					headers: {},
					config: { headers: { Authorization: `Bearer ${TOKEN}` } },
					data: {
						error: "invalid_token",
						error_description: `Invalid token of ${EMAIL}`,
					},
					request: {
						responseURL: "https://oauth2.googleapis.com/tokeninfo",
					},
				},
			),
		);

		await expect(validateGoogleToken(TOKEN)).resolves.toBeUndefined();

		const all = hoisted.logged.join("\n");
		expect(all).not.toContain(TOKEN.slice(0, 10));
		expect(all).not.toContain(EMAIL);
		expect(JSON.parse(hoisted.logged[0])).toMatchObject({
			errorName: "GaxiosError",
			status: 400,
			code: "invalid_token",
			msg: "Unable to perform token validation /validateGoogleToken",
		});
	});

	it("keeps the expiry check for a valid token", async () => {
		hoisted.getTokenInfo.mockResolvedValueOnce({
			expiry_date: Date.now() + 60_000,
			email: EMAIL,
		});

		await expect(validateGoogleToken(TOKEN)).resolves.toBe(200);
		expect(hoisted.logged).toHaveLength(0);
	});
});
