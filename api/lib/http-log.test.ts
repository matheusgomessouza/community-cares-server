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
	app.put("/me/nickname", express.json(), (_req, res) => {
		res.status(200).json({ ok: true });
	});
	app.post("/auth/refresh", (_req, res) => {
		res.cookie("refresh", "CANARY-refresh-jwt", { httpOnly: true });
		res.status(200).json({ ok: true });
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

	// ADR-002: the nickname and the events travel in the body, because the
	// request line logs the URL and the headers only.
	it("does not write the request body", async () => {
		const { app, lines } = appWithCapturedLog();

		await request(app)
			.put("/me/nickname")
			.send({ nickname: "CANARY-nickname" });
		await new Promise((resolve) => setTimeout(resolve, 20));

		expect(lines.length).toBeGreaterThan(0);
		expect(lines.join("")).not.toContain("CANARY-nickname");
	});

	it("does not write a reset token from the Referer header", async () => {
		const { app, lines } = appWithCapturedLog();

		await request(app)
			.get("/admin-users/password-reset/validate")
			.set(
				"Referer",
				"https://admin.example/reset-password?token=CANARY-referer&lang=en",
			);
		await new Promise((resolve) => setTimeout(resolve, 20));

		expect(lines.join("")).not.toContain("CANARY-referer");
		const entry = JSON.parse(lines[lines.length - 1]);
		expect(entry.req.headers.referer).toBe(
			"https://admin.example/reset-password?token=[REDACTED]&lang=en",
		);
	});

	it("drops the fragment of the Referer header", async () => {
		const { app, lines } = appWithCapturedLog();

		await request(app)
			.get("/admin-users/password-reset/validate")
			.set(
				"Referer",
				"https://admin.example/reset-password#token=CANARY-hash",
			);
		await new Promise((resolve) => setTimeout(resolve, 20));

		expect(lines.join("")).not.toContain("CANARY-hash");
		const entry = JSON.parse(lines[lines.length - 1]);
		expect(entry.req.headers.referer).toBe(
			"https://admin.example/reset-password",
		);
	});
});

describe("HTTP response log", () => {
	it("does not write the refresh cookie of the answer", async () => {
		const { app, lines } = appWithCapturedLog();

		await request(app).post("/auth/refresh");
		await new Promise((resolve) => setTimeout(resolve, 20));

		expect(lines.length).toBeGreaterThan(0);
		expect(lines.join("")).not.toContain("CANARY-refresh-jwt");
		const entry = JSON.parse(lines[lines.length - 1]);
		expect(entry.res.headers["set-cookie"]).toBe("[REDACTED]");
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
		["/a?token[]=x", "/a?token[]=[REDACTED]"],
		["/a?token[a]=x", "/a?token[a]=[REDACTED]"],
		["/a?token%5B%5D=x", "/a?token%5B%5D=[REDACTED]"],
		["/a?token+=x", "/a?token+=[REDACTED]"],
	])("writes %s as %s", (input, expected) => {
		expect(redactUrl(input)).toBe(expected);
	});
});

describe("redactUrl cost", () => {
	it("processes a 16 kB key of brackets and a line break in linear time", () => {
		const url = `/?${"[".repeat(16000)}%0A=1&token=x`;
		const start = performance.now();
		const result = redactUrl(url);
		const elapsed = performance.now() - start;

		expect(result?.endsWith("token=[REDACTED]")).toBe(true);
		expect(elapsed).toBeLessThan(50);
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
