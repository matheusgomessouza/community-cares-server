import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadSecrets } from "./bootstrap.js";

const { getAccessToken, getClient } = vi.hoisted(() => ({
	getAccessToken: vi.fn(),
	getClient: vi.fn(),
}));

vi.mock("google-auth-library", () => ({
	GoogleAuth: vi.fn(() => ({ getClient })),
}));

function secretResponse(value: string) {
	return {
		ok: true,
		json: async () => ({
			payload: { data: Buffer.from(value).toString("base64") },
		}),
	};
}

describe("loadSecrets", () => {
	const originalEnv = { ...process.env };

	beforeEach(() => {
		vi.clearAllMocks();
		getClient.mockResolvedValue({ getAccessToken });
		getAccessToken.mockResolvedValue({ token: "access-token" });
	});

	afterEach(() => {
		process.env = { ...originalEnv };
		vi.unstubAllGlobals();
	});

	it("writes every secret into process.env", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => secretResponse("value-from-gcp")),
		);

		await loadSecrets();

		expect(process.env.AUTH_SECRET_KEY).toBe("value-from-gcp");
		expect(process.env.DATABASE_URL).toBe("value-from-gcp");
		expect(process.env.GOOGLE_SECRET).toBe("value-from-gcp");
	});

	it("throws when Secret Manager rejects the read", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => ({ ok: false, status: 403 })),
		);

		await expect(loadSecrets()).rejects.toThrow("HTTP 403");
	});

	it("names the GCP status and reason of a refused read", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => ({
				ok: false,
				status: 403,
				json: async () => ({
					error: {
						code: 403,
						message: "Billing is disabled for project 123.",
						status: "PERMISSION_DENIED",
						details: [{ reason: "BILLING_DISABLED" }],
					},
				}),
			})),
		);

		await expect(loadSecrets()).rejects.toThrow(
			/^Secret Manager returned HTTP 403 \(PERMISSION_DENIED, BILLING_DISABLED\) for ccs-/,
		);
	});

	it("keeps free text of the GCP answer out of the error", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => ({
				ok: false,
				status: 403,
				json: async () => ({
					error: {
						status: "denied\nFAKE LOG LINE",
						details: [{ reason: "x".repeat(10) }],
					},
				}),
			})),
		);

		const error = await loadSecrets().catch((e: Error) => e);
		expect(error).toBeInstanceOf(Error);
		expect((error as Error).message).toMatch(
			/^Secret Manager returned HTTP 403 for ccs-/,
		);
	});

	it("keeps at most 5 unique GCP codes", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => ({
				ok: false,
				status: 403,
				json: async () => ({
					error: {
						status: "PERMISSION_DENIED",
						details: Array.from({ length: 1000 }, (_, index) => ({
							reason:
								index % 2
									? "BILLING_DISABLED"
									: `CODE_${"A".repeat(index % 7)}`,
						})),
					},
				}),
			})),
		);

		const error = (await loadSecrets().catch((e: Error) => e)) as Error;
		const codes = error.message.match(/\(([^)]*)\)/)?.[1].split(", ");
		expect(codes).toHaveLength(5);
		expect(new Set(codes).size).toBe(5);
		expect(codes?.[0]).toBe("PERMISSION_DENIED");
	});

	it("ignores details that are not a list", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => ({
				ok: false,
				status: 403,
				json: async () => ({
					error: {
						status: "PERMISSION_DENIED",
						details: { reason: "BILLING_DISABLED" },
					},
				}),
			})),
		);

		await expect(loadSecrets()).rejects.toThrow(
			/^Secret Manager returned HTTP 403 \(PERMISSION_DENIED\) for ccs-/,
		);
	});

	it("throws when a secret is still a placeholder", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => secretResponse("__unset__")),
		);

		await expect(loadSecrets()).rejects.toThrow("placeholder");
	});

	it("does not read ccs-SMTP_PASS when SMTP_USER is not set", async () => {
		delete process.env.SMTP_USER;
		delete process.env.SMTP_PASS;
		const fetchMock = vi.fn(async (url: string) =>
			url.includes("ccs-SMTP_PASS")
				? { ok: false, status: 403 }
				: secretResponse("value-from-gcp"),
		);
		vi.stubGlobal("fetch", fetchMock);

		await loadSecrets();

		expect(fetchMock).toHaveBeenCalledTimes(8);
		expect(process.env.SMTP_PASS).toBeUndefined();
	});

	it("reads ccs-SMTP_PASS when SMTP_USER is set", async () => {
		process.env.SMTP_USER = "resend";
		const fetchMock = vi.fn(async (url: string) =>
			secretResponse(
				url.includes("ccs-SMTP_PASS") ? "smtp-key" : "value",
			),
		);
		vi.stubGlobal("fetch", fetchMock);

		await loadSecrets();

		expect(fetchMock).toHaveBeenCalledTimes(9);
		expect(process.env.SMTP_PASS).toBe("smtp-key");
	});

	it.each([
		["unset", undefined, false],
		["false", "false", false],
		["TRUE", "TRUE", false],
		["true", "true", true],
	])(
		"reads ccs-GOOGLE_ROUTES_API_KEY only when ROUTES_ENABLED is exactly true (%s)",
		async (_name, enabled, reads) => {
			delete process.env.SMTP_USER;
			delete process.env.ASSISTANT_ENABLED;
			delete process.env.GOOGLE_ROUTES_API_KEY;
			if (enabled === undefined) delete process.env.ROUTES_ENABLED;
			else process.env.ROUTES_ENABLED = enabled;
			const fetchMock = vi.fn(async (url: string) =>
				url.includes("ccs-GOOGLE_ROUTES_API_KEY")
					? secretResponse("routes-key")
					: secretResponse("value"),
			);
			vi.stubGlobal("fetch", fetchMock);

			await loadSecrets();

			expect(fetchMock).toHaveBeenCalledTimes(reads ? 9 : 8);
			expect(process.env.GOOGLE_ROUTES_API_KEY).toBe(
				reads ? "routes-key" : undefined,
			);
		},
	);

	it("stops the boot when ROUTES_ENABLED is true and ccs-GOOGLE_ROUTES_API_KEY is refused", async () => {
		process.env.ROUTES_ENABLED = "true";
		vi.stubGlobal(
			"fetch",
			vi.fn(async (url: string) =>
				url.includes("ccs-GOOGLE_ROUTES_API_KEY")
					? { ok: false, status: 403 }
					: secretResponse("value"),
			),
		);

		await expect(loadSecrets()).rejects.toThrow(
			"HTTP 403 for ccs-GOOGLE_ROUTES_API_KEY",
		);
	});

	it("stops the boot when SMTP_USER is set and ccs-SMTP_PASS cannot be read", async () => {
		process.env.SMTP_USER = "resend";
		vi.stubGlobal(
			"fetch",
			vi.fn(async (url: string) =>
				url.includes("ccs-SMTP_PASS")
					? { ok: false, status: 404 }
					: secretResponse("value"),
			),
		);

		await expect(loadSecrets()).rejects.toThrow(
			"HTTP 404 for ccs-SMTP_PASS",
		);
	});

	it.each([
		["unset", undefined, "g", "o", []],
		["false", "false", "g", "o", []],
		["true", "true", "g", "o", ["GROQ_API_KEY", "OPENROUTER_API_KEY"]],
		["true, Groq models only", "true", "g", " ", ["GROQ_API_KEY"]],
		[
			"true, OpenRouter models only",
			"true",
			undefined,
			"o",
			["OPENROUTER_API_KEY"],
		],
	])(
		"reads the assistant keys when ASSISTANT_ENABLED is %s",
		async (_name, enabled, groq, openrouter, expected) => {
			delete process.env.SMTP_USER;
			for (const [name, value] of [
				["ASSISTANT_ENABLED", enabled],
				["ASSISTANT_GROQ_MODELS", groq],
				["ASSISTANT_OPENROUTER_MODELS", openrouter],
				["GROQ_API_KEY", undefined],
				["OPENROUTER_API_KEY", undefined],
			] as const) {
				if (value === undefined) delete process.env[name];
				else process.env[name] = value;
			}
			const fetchMock = vi.fn(async () => secretResponse("value"));
			vi.stubGlobal("fetch", fetchMock);

			await loadSecrets();

			expect(fetchMock).toHaveBeenCalledTimes(8 + expected.length);
			expect(
				["GROQ_API_KEY", "OPENROUTER_API_KEY"].filter(
					(name) => process.env[name] === "value",
				),
			).toEqual(expected);
		},
	);
});
