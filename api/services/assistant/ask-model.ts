import type { ChatMessage } from "api/lib/assistant-prompt.js";
import { logger } from "api/lib/logger.js";

export const ASSISTANT_ATTEMPT_TIMEOUT_MS = 15_000;
export const ASSISTANT_TOTAL_BUDGET_MS = 25_000;
export const ASSISTANT_MAX_ANSWER_LENGTH = 2000;
const OPENROUTER_MAX_MODELS = 3;
// Reasoning tokens count too, so a limit near the answer length gives an
// empty or cut answer.
const MAX_TOKENS = 1024;

type ModelRequest = {
	choice: { model: string } | { models: string[] };
	options: object;
};

type Provider = {
	name: string;
	url: string;
	keyVariable: string;
	modelsVariable: string;
	requests: (models: string[]) => ModelRequest[];
};

const PROVIDERS: readonly Provider[] = [
	{
		name: "groq",
		url: "https://api.groq.com/openai/v1/chat/completions",
		keyVariable: "GROQ_API_KEY",
		modelsVariable: "ASSISTANT_GROQ_MODELS",
		requests: (models) =>
			models.map((model) => ({
				choice: { model },
				options: {
					max_completion_tokens: MAX_TOKENS,
					include_reasoning: false,
					...groqEffort(model),
				},
			})),
	},
	{
		name: "openrouter",
		url: "https://openrouter.ai/api/v1/chat/completions",
		keyVariable: "OPENROUTER_API_KEY",
		modelsVariable: "ASSISTANT_OPENROUTER_MODELS",
		// OpenRouter refuses a longer list with 400, and tries the entries in
		// order by itself.
		requests: (models) => [
			{
				choice: { models: models.slice(0, OPENROUTER_MAX_MODELS) },
				options: {
					max_tokens: MAX_TOKENS,
					reasoning: { effort: "low", exclude: true },
				},
			},
		],
	},
];

// Groq answers 400 for an effort that the model does not support.
function groqEffort(model: string) {
	if (model.startsWith("openai/gpt-oss")) return { reasoning_effort: "low" };
	if (model.startsWith("qwen/qwen3")) return { reasoning_effort: "none" };
	return {};
}

export function warnAboutUnusedModels() {
	const { length } = modelList(process.env.ASSISTANT_OPENROUTER_MODELS);
	if (length > OPENROUTER_MAX_MODELS) {
		logger.warn(
			{ configured: length, used: OPENROUTER_MAX_MODELS },
			"ASSISTANT_OPENROUTER_MODELS is too long; the server uses the first models only",
		);
	}
}

function modelList(value: string | undefined): string[] {
	return (value ?? "")
		.split(",")
		.map((model) => model.trim())
		.filter(Boolean);
}

export function activeProviders() {
	return PROVIDERS.map((provider) => ({
		...provider,
		key: process.env[provider.keyVariable] ?? "",
		models: modelList(process.env[provider.modelsVariable]),
	})).filter(({ key, models }) => key !== "" && models.length > 0);
}

type Completion = {
	model?: unknown;
	choices?: { message?: { content?: unknown }; finish_reason?: unknown }[];
} | null;

type Attempt = ModelRequest & { provider: string; url: string; key: string };

/**
 * Tries the models in order and returns the first answer, or null when every
 * attempt failed or the total budget ended.
 */
export async function askModel(
	messages: ChatMessage[],
): Promise<string | null> {
	const deadline = Date.now() + ASSISTANT_TOTAL_BUDGET_MS;
	for (const { name, url, key, models, requests } of activeProviders()) {
		for (const modelRequest of requests(models)) {
			const left = deadline - Date.now();
			if (left <= 0) return null;
			const text = await attempt(
				{ provider: name, url, key, ...modelRequest },
				messages,
				Math.min(left, ASSISTANT_ATTEMPT_TIMEOUT_MS),
			);
			if (text) return text;
		}
	}
	return null;
}

// The log never gets the messages, the answer or the error text, because an
// error of the provider can quote the prompt.
async function attempt(
	{ provider, url, key, choice, options }: Attempt,
	messages: ChatMessage[],
	timeoutMs: number,
): Promise<string | null> {
	const startedAt = Date.now();
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	let status: number | undefined;

	const fail = (
		failure: "http" | "timeout" | "network" | "empty" | "length",
	) => {
		logger.warn(
			{
				assistant: {
					provider,
					...choice,
					status,
					failure,
					ms: Date.now() - startedAt,
				},
			},
			"Assistant model call failed",
		);
		return null;
	};

	try {
		const response = await fetch(url, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${key}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				...choice,
				...options,
				temperature: 0.2,
				messages,
			}),
			signal: controller.signal,
		});
		status = response.status;
		if (!response.ok) {
			// An unread body keeps the connection of undici open.
			await response.body?.cancel();
			return fail("http");
		}

		// The timer still runs here: the provider can send the headers and
		// then stall the body.
		const completion = (await response.json()) as Completion;
		const first = completion?.choices?.[0];
		if (first?.finish_reason === "length") return fail("length");
		const content = first?.message?.content;
		const text =
			typeof content === "string"
				? content.trim().slice(0, ASSISTANT_MAX_ANSWER_LENGTH)
				: "";
		if (!text) return fail("empty");

		const model = completion?.model;
		logger.info(
			{
				assistant: {
					provider,
					model:
						typeof model === "string"
							? model.slice(0, 100)
							: undefined,
					status,
					ms: Date.now() - startedAt,
				},
			},
			"Assistant model call answered",
		);
		return text;
	} catch {
		return fail(controller.signal.aborted ? "timeout" : "network");
	} finally {
		clearTimeout(timer);
	}
}
