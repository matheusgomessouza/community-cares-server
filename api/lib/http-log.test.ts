import { describe, expect, it } from "vitest";
import express from "express";
import pino from "pino";
import pinoHttp from "pino-http";
import request from "supertest";

import { httpLoggerOptions, redactQuery, redactUrl } from "./http-log.js";
import { loggerOptions } from "./logger.js";

function appWithCapturedLog() {
	const lines: string[] = [];
	const logger = pino(
		{ ...loggerOptions, level: "info" },
		{ write: (line: string) => lines.push(line) },
	);
	const app = express();
	app.use(pinoHttp(httpLoggerOptions(logger)));
	app.get("/admin-users/password-reset/validate", (_req, res) => {
		res.status(400).json({ valid: false });
	});
	return { app, lines };
}

describe("HTTP request log", () => {
	it("does not write the password reset token", async () => {
		const { app, lines } = appWithCapturedLog();

		await request(app).get(
			"/admin-users/password-reset/validate?token=CANARY-reset-token&lang=en",
		);
		await new Promise((resolve) => setTimeout(resolve, 20));

		const output = lines.join("");
		expect(lines.length).toBeGreaterThan(0);
		expect(output).not.toContain("CANARY-reset-token");
		const entry = JSON.parse(lines[lines.length - 1]);
		expect(entry.req.url).toBe(
			"/admin-users/password-reset/validate?token=[REDACTED]&lang=en",
		);
		expect(entry.req.query).toEqual({ token: "[REDACTED]", lang: "en" });
	});
});

describe("redactUrl", () => {
	it.each([
		["/a", "/a"],
		["/a?lang=en", "/a?lang=en"],
		["/a?token=x", "/a?token=[REDACTED]"],
		["/a?Token=x&b=1", "/a?Token=[REDACTED]&b=1"],
		["/a?%74oken=x", "/a?%74oken=[REDACTED]"],
		["/a?code=x&state=y", "/a?code=[REDACTED]&state=y"],
		["/a?token=x#part", "/a?token=[REDACTED]"],
		["/a?%E0%A4%A=1", "/a?%E0%A4%A=1"],
	])("writes %s as %s", (input, expected) => {
		expect(redactUrl(input)).toBe(expected);
	});
});

describe("redactQuery", () => {
	it("replaces the sensitive keys and keeps the others", () => {
		expect(
			redactQuery({ token: "x", refresh_token: "y", lang: "en" }),
		).toEqual({
			token: "[REDACTED]",
			refresh_token: "[REDACTED]",
			lang: "en",
		});
		expect(redactQuery(undefined)).toBeUndefined();
	});
});
