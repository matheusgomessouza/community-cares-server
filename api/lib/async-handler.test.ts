import express from "express";
import bodyParser from "body-parser";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";

import { logger } from "api/lib/logger.js";
import { asyncHandler, errorHandler } from "./async-handler.js";

function app(handler: express.RequestHandler) {
	const server = express();
	server.use(bodyParser.json());
	server.post("/", handler);
	server.use(errorHandler);
	return server;
}

describe("asyncHandler and errorHandler", () => {
	it("answers 500 for a rejected route, without the error text", async () => {
		const logError = vi.spyOn(logger, "error").mockImplementation(() => {});
		const res = await request(
			app(
				asyncHandler(async () => {
					throw new Error("db.internal:5432 password=secret");
				}),
			),
		).post("/");

		expect(res.status).toBe(500);
		expect(JSON.stringify(res.body)).not.toContain("db.internal");
		expect(logError).toHaveBeenCalledWith(
			{ db: { name: "Error", code: undefined } },
			"Unhandled route error",
		);
		expect(JSON.stringify(logError.mock.calls)).not.toContain("secret");
		logError.mockRestore();
	});

	it("keeps the 400 of a malformed JSON body", async () => {
		const res = await request(
			app(asyncHandler(async (_req, res) => res.sendStatus(204))),
		)
			.post("/")
			.set("Content-Type", "application/json")
			.send('{"name": "x", "password": "secret"');

		expect(res.status).toBe(400);
		expect(JSON.stringify(res.body)).not.toContain("secret");
	});

	it("survives an error object with a getter that throws", async () => {
		const logError = vi.spyOn(logger, "error").mockImplementation(() => {});
		const hostile = Object.defineProperty(new Error("x"), "code", {
			get() {
				throw new Error("getter");
			},
		});
		const res = await request(
			app(
				asyncHandler(async () => {
					throw hostile;
				}),
			),
		).post("/");

		expect(res.status).toBe(500);
		logError.mockRestore();
	});
});
