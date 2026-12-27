import type { ChatMessage } from "api/lib/assistant-prompt.js";
import { logger } from "api/lib/logger.js";

export const ASSISTANT_ATTEMPT_TIMEOUT_MS = 15_000;
export const ASSISTANT_TOTAL_BUDGET_MS = 25_000;
export const ASSISTANT_MAX_ANSWER_LENGTH = 2000;
const OPENROUTER_MAX_MODELS = 3;

type Provider = {
	name: string;
	url: string;
	keyVariable: string;
	modelsVariable: string;
	// 1 entry per request, with the fields that choose the model.
	requests: (
		models: string[],
	) => ({ model: string } | { models: string[] })[];
};

const PROVIDERS: readonly Provider[] = [
	{
		name: "groq",
		url: "https://api.groq.com/openai/v1/chat/completions",
		keyVariable: "GROQ_API_KEY",
		modelsVariable: "ASSISTANT_GROQ_MODELS",
		requests: (models) => models.map((model) => ({ model })),
	},
	{
		name: "openrouter",
		url: "https://openrouter.ai/api/v1/chat/completions",
		keyVariable: "OPENROUTER_API_KEY",
		modelsVariable: "ASSISTANT_OPENROUTER_MODELS",
		// OpenRouter refuses a longer list with 400, and tries the entries in
		// order by itself.
		requests: (models) => [
			{ models: models.slice(0, OPENROUTER_MAX_MODELS) },
		],
	},
];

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
	choices?: { message?: { content?: unknown } }[];
} | null;

type Attempt = {
	provider: string;
	url: string;
	key: string;
	choice: { model: string } | { models: string[] };
};

/**
 * Tries the models in order and returns the first answer, or null when every
 * attempt failed or the total budget ended.
 */
export async function askModel(
	messages: ChatMessage[],
): Promise<string | null> {
	const deadline = Date.now() + ASSISTANT_TOTAL_BUDGET_MS;
	for (const { name, url, key, models, requests } of activeProviders()) {
		for (const choice of requests(models)) {
			const left = deadline - Date.now();
			if (left <= 0) return null;
			const text = await attempt(
				{ provider: name, url, key, choice },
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
	{ provider, url, key, choice }: Attempt,
	messages: ChatMessage[],
	timeoutMs: number,
): Promise<string | null> {
	const startedAt = Date.now();
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	let status: number | undefined;

	const fail = (failure: "http" | "timeout" | "network" | "empty") => {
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
				max_tokens: 300,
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
		const content = completion?.choices?.[0]?.message?.content;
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
