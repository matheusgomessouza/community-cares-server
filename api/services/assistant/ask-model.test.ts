import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { logger } from "api/lib/logger.js";
import { askModel } from "./ask-model.js";

const MESSAGES = [
	{ role: "system" as const, content: "secret prompt" },
	{ role: "user" as const, content: "secret question" },
];

const fetchMock = vi.fn();

function answer(content: unknown, finish_reason = "stop") {
	return new Response(
		JSON.stringify({
			model: "answered-model",
			choices: [{ message: { content }, finish_reason }],
		}),
	);
}

function call(index: number) {
	const [url, init] = fetchMock.mock.calls[index] as [string, RequestInit];
	return {
		host: new URL(url).host,
		authorization: (init.headers as Record<string, string>).Authorization,
		body: JSON.parse(init.body as string),
	};
}

// Never answers, as a stalled provider, and rejects when the timer aborts.
function stalled(_url: string, init: RequestInit) {
	return new Promise((_resolve, reject) => {
		init.signal?.addEventListener("abort", () =>
			reject(new DOMException("Aborted", "AbortError")),
		);
	});
}

describe("askModel", () => {
	let warn: ReturnType<typeof vi.spyOn>;
	let info: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		fetchMock.mockReset();
		vi.stubGlobal("fetch", fetchMock);
		vi.stubEnv("GROQ_API_KEY", "groq-key");
		vi.stubEnv("ASSISTANT_GROQ_MODELS", "groq-1, groq-2");
		vi.stubEnv("OPENROUTER_API_KEY", "openrouter-key");
		vi.stubEnv(
			"ASSISTANT_OPENROUTER_MODELS",
			"a:free,b:free,c:free,d:free",
		);
		warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
		info = vi.spyOn(logger, "info").mockImplementation(() => {});
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
	});

	it("moves to the next Groq model after a 429", async () => {
		fetchMock
			.mockResolvedValueOnce(new Response("busy", { status: 429 }))
			.mockResolvedValueOnce(answer("  Hello  "));

		expect(await askModel(MESSAGES)).toBe("Hello");
		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(call(0).body.model).toBe("groq-1");
		expect(call(1)).toEqual({
			host: "api.groq.com",
			authorization: "Bearer groq-key",
			body: {
				model: "groq-2",
				max_completion_tokens: 1024,
				include_reasoning: false,
				temperature: 0.2,
				messages: MESSAGES,
			},
		});
	});

	it("sends the first 3 models to OpenRouter in 1 request after Groq fails", async () => {
		fetchMock
			.mockResolvedValueOnce(new Response("bad", { status: 400 }))
			.mockRejectedValueOnce(new TypeError("fetch failed"))
			.mockResolvedValueOnce(answer("Hello"));

		expect(await askModel(MESSAGES)).toBe("Hello");
		expect(fetchMock).toHaveBeenCalledTimes(3);
		expect(call(2)).toEqual({
			host: "openrouter.ai",
			authorization: "Bearer openrouter-key",
			body: {
				models: ["a:free", "b:free", "c:free"],
				max_tokens: 1024,
				reasoning: { effort: "low", exclude: true },
				temperature: 0.2,
				messages: MESSAGES,
			},
		});
	});

	it("returns null after empty, missing and unreadable answers", async () => {
		fetchMock
			.mockResolvedValueOnce(answer("   "))
			.mockResolvedValueOnce(new Response('{"error":{"code":429}}'))
			.mockResolvedValueOnce(new Response("not json"));

		expect(await askModel(MESSAGES)).toBeNull();
		expect(fetchMock).toHaveBeenCalledTimes(3);
		expect(
			warn.mock.calls.map(
				([entry]) =>
					(entry as { assistant: { failure: string } }).assistant
						.failure,
			),
		).toEqual(["empty", "empty", "network"]);
	});

	it.each([
		["openai/gpt-oss-120b", "low"],
		["openai/gpt-oss-20b", "low"],
		["qwen/qwen3.8-27b", "none"],
		["llama-3.3-70b-versatile", undefined],
	])("sends Groq the reasoning effort of %s", async (model, effort) => {
		vi.stubEnv("ASSISTANT_GROQ_MODELS", model);
		fetchMock.mockResolvedValueOnce(answer("Hello"));

		await askModel(MESSAGES);

		expect(call(0).body.reasoning_effort).toBe(effort);
	});

	it("moves to the next model when the token limit cuts the answer", async () => {
		fetchMock
			.mockResolvedValueOnce(answer("A cut ans", "length"))
			.mockResolvedValueOnce(answer("Whole answer"));

		expect(await askModel(MESSAGES)).toBe("Whole answer");
		expect(warn.mock.calls[0][0]).toMatchObject({
			assistant: { model: "groq-1", failure: "length" },
		});
	});

	it("skips a provider with no key", async () => {
		vi.stubEnv("GROQ_API_KEY", "");
		fetchMock.mockResolvedValueOnce(answer("Hello"));

		expect(await askModel(MESSAGES)).toBe("Hello");
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(call(0).host).toBe("openrouter.ai");
	});

	it("cuts the answer at 2000 characters", async () => {
		fetchMock.mockResolvedValueOnce(answer("x".repeat(2001)));

		expect(await askModel(MESSAGES)).toHaveLength(2000);
	});

	it("stops an attempt after 15 s and all attempts after 25 s", async () => {
		vi.useFakeTimers();
		fetchMock.mockImplementation(stalled);
		let result: string | null | undefined;
		void askModel(MESSAGES).then((text) => {
			result = text;
		});

		await vi.advanceTimersByTimeAsync(14_999);
		expect(fetchMock).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(1);
		expect(fetchMock).toHaveBeenCalledTimes(2);
		await vi.advanceTimersByTimeAsync(9_999);
		expect(result).toBeUndefined();
		await vi.advanceTimersByTimeAsync(1);
		expect(result).toBeNull();
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it("stops an attempt whose body stalls after the headers", async () => {
		vi.useFakeTimers();
		vi.stubEnv("ASSISTANT_OPENROUTER_MODELS", "");
		vi.stubEnv("ASSISTANT_GROQ_MODELS", "groq-1");
		fetchMock.mockImplementation(
			async (url: string, init: RequestInit) => ({
				ok: true,
				status: 200,
				json: () => stalled(url, init),
			}),
		);
		const result = askModel(MESSAGES);

		await vi.advanceTimersByTimeAsync(15_000);
		expect(await result).toBeNull();
	});

	it("logs the provider, model, status and failure, and no text or key", async () => {
		fetchMock
			.mockResolvedValueOnce(new Response("secret echo", { status: 401 }))
			.mockResolvedValueOnce(answer("secret answer"));

		await askModel(MESSAGES);

		expect(warn).toHaveBeenCalledExactlyOnceWith(
			{
				assistant: {
					provider: "groq",
					model: "groq-1",
					status: 401,
					failure: "http",
					ms: expect.any(Number),
				},
			},
			"Assistant model call failed",
		);
		expect(info).toHaveBeenCalledExactlyOnceWith(
			{
				assistant: {
					provider: "groq",
					model: "answered-model",
					status: 200,
					ms: expect.any(Number),
				},
			},
			"Assistant model call answered",
		);
	});
});
