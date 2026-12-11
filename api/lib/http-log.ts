import { randomUUID } from "node:crypto";
import type { Options } from "pino-http";
import type pino from "pino";

// pino-http logs req.url and req.query of every request. The admin sends the
// password reset token in GET /admin-users/password-reset/validate?token=, and
// the redact paths of the logger do not reach inside a URL string.
const SENSITIVE_QUERY_KEYS = new Set([
	"token",
	"code",
	"password",
	"access_token",
	"refresh_token",
	"id_token",
]);

const CENSOR = "[REDACTED]";

export function redactUrl(url: string | undefined): string | undefined {
	if (!url) return url;
	const start = url.indexOf("?");
	if (start === -1) return url;

	const hashStart = url.indexOf("#", start);
	const query = url.slice(
		start + 1,
		hashStart === -1 ? undefined : hashStart,
	);
	const redacted = query
		.split("&")
		.map((pair) => {
			const separator = pair.indexOf("=");
			const rawKey = separator === -1 ? pair : pair.slice(0, separator);
			let key = rawKey;
			try {
				key = decodeURIComponent(rawKey.replace(/\+/g, " "));
			} catch {
				// A malformed escape keeps the raw key, which the set does not match.
			}
			// The query parser reads "token[]" and "token[x]" as the key "token".
			// indexOf, not a regex: /\[.*$/ backtracks on a key with many "["
			// and a line break, and this code runs on every request.
			const bracket = key.indexOf("[");
			if (bracket !== -1) key = key.slice(0, bracket);
			key = key.trim();
			return SENSITIVE_QUERY_KEYS.has(key.toLowerCase())
				? `${rawKey}=${CENSOR}`
				: pair;
		})
		.join("&");

	return `${url.slice(0, start)}?${redacted}`;
}

export function redactQuery(query: unknown): unknown {
	if (!query || typeof query !== "object") return query;
	return Object.fromEntries(
		Object.entries(query as Record<string, unknown>).map(([key, value]) => [
			key,
			SENSITIVE_QUERY_KEYS.has(key.trim().toLowerCase()) ? CENSOR : value,
		]),
	);
}

export function httpLoggerOptions(logger: pino.Logger): Options {
	return {
		logger,
		genReqId: (req) =>
			(req.headers["x-request-id"] as string) || randomUUID(),
		customLogLevel: (_req, res, err) => {
			if (res.statusCode >= 500 || err) return "error";
			if (res.statusCode >= 400) return "warn";
			return "info";
		},
		autoLogging: {
			ignore: (req) =>
				req.url === "/" ||
				(req.url ? req.url.startsWith("/api-docs") : false),
		},
		serializers: {
			req: (req) => {
				req.url = redactUrl(req.url);
				req.query = redactQuery(req.query);
				// The serialized headers are the live headers of the request,
				// so the change goes to a copy.
				const referer = req.headers?.referer;
				if (typeof referer === "string") {
					// A browser never sends the fragment, but another client can
					// send "#token=" with no "?", which redactUrl keeps whole.
					const hash = referer.indexOf("#");
					const withoutFragment =
						hash === -1 ? referer : referer.slice(0, hash);
					req.headers = {
						...req.headers,
						referer: redactUrl(withoutFragment),
					};
				}
				return req;
			},
		},
	};
}
