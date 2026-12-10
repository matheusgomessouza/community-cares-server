import express from "express";
import bodyParser from "body-parser";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";

import { logger } from "api/lib/logger.js";
import { asyncHandler, errorHandler } from "./async-handler.js";

function app(...handlers: express.RequestHandler[]) {
	const server = express();
	server.use(bodyParser.json());
	server.post("/", ...handlers);
	server.use(errorHandler);
	return server;
}

describe("asyncHandler and errorHandler", () => {
	it("answers JSON 500 for a rejected route, without the error text", async () => {
		const logError = vi.spyOn(logger, "error").mockImplementation(() => {});
		const res = await request(
			app(
				asyncHandler(async () => {
					throw new Error("db.internal:5432 password=secret");
				}),
			),
		).post("/");

		expect(res.status).toBe(500);
		expect(res.type).toBe("application/json");
		expect(res.text).not.toContain("db.internal");
		expect(logError).toHaveBeenCalledWith(
			{ db: { name: "Error", code: undefined } },
			"Unhandled route error",
		);
		expect(JSON.stringify(logError.mock.calls)).not.toContain("secret");
		logError.mockRestore();
	});

	it("keeps the 400 of a malformed JSON body, as JSON", async () => {
		const res = await request(
			app(asyncHandler(async (_req, res) => res.sendStatus(204))),
		)
			.post("/")
			.set("Content-Type", "application/json")
			.send('{"name": "x", "password": "secret"');

		expect(res.status).toBe(400);
		expect(res.type).toBe("application/json");
		expect(res.body).toEqual({ message: "Error: Invalid request." });
		expect(res.text).not.toContain("secret");
	});

	it("answers 500 for a 4xx error that a parser did not mark as exposed", async () => {
		const logError = vi.spyOn(logger, "error").mockImplementation(() => {});
		const res = await request(
			app(
				asyncHandler(async () => {
					throw Object.assign(new Error("upstream said 401"), {
						status: 401,
					});
				}),
			),
		).post("/");

		expect(res.status).toBe(500);
		expect(logError).toHaveBeenCalled();
		logError.mockRestore();
	});

	it.each([null, undefined, "", 0])(
		"answers JSON 500 for a route that rejects with %j",
		async (value) => {
			const logError = vi
				.spyOn(logger, "error")
				.mockImplementation(() => {});
			const res = await request(
				app(
					asyncHandler(async () => {
						throw value;
					}),
				),
			).post("/");

			expect(res.status).toBe(500);
			expect(res.type).toBe("application/json");
			logError.mockRestore();
		},
	);

	it("keeps the 400 of a malformed route parameter, without a log", async () => {
		const logError = vi.spyOn(logger, "error").mockImplementation(() => {});
		const server = express();
		server.delete(
			"/:id",
			asyncHandler(async (_req, res) => res.sendStatus(204)),
		);
		server.use(errorHandler);

		const res = await request(server).delete("/%");

		expect(res.status).toBe(400);
		expect(res.type).toBe("application/json");
		expect(res.text).not.toContain("Failed to decode");
		expect(logError).not.toHaveBeenCalled();
		logError.mockRestore();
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
		expect(res.type).toBe("application/json");
		logError.mockRestore();
	});

	it("closes the response without the stack when the route fails after it answered", async () => {
		const logError = vi.spyOn(logger, "error").mockImplementation(() => {});
		const stderr = vi.spyOn(console, "error").mockImplementation(() => {});
		const server = app(
			asyncHandler(async (_req, res) => {
				res.status(200).write("partial");
				throw new Error("after send hunter2");
			}),
		);
		// Express prints the stack only outside the "test" env.
		server.set("env", "development");
		const res = await request(server)
			.post("/")
			.catch((error: Error) => error);

		expect(res).toBeDefined();
		expect(JSON.stringify(stderr.mock.calls)).not.toContain("hunter2");
		stderr.mockRestore();
		logError.mockRestore();
	});
});
