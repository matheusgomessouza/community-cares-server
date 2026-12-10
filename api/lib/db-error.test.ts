import { describe, expect, it } from "vitest";

import { errorSummary } from "./db-error.js";

describe("errorSummary", () => {
	it("keeps the Prisma code and leaves the message out", () => {
		const error = Object.assign(
			new Error("Invalid value password=hunter2 at db.internal:5432"),
			{ name: "PrismaClientKnownRequestError", code: "P2002" },
		);
		expect(errorSummary(error)).toEqual({
			name: "PrismaClientKnownRequestError",
			code: "P2002",
		});
	});

	it("keeps the code and the SMTP status of a mail error", () => {
		const error = Object.assign(
			new Error("550 Recipient ana@example.com rejected"),
			{ code: "EENVELOPE", responseCode: 550 },
		);
		const summary = errorSummary(error);
		expect(summary).toEqual({
			name: "Error",
			code: "EENVELOPE",
			status: 550,
		});
		expect(JSON.stringify(summary)).not.toContain("ana@");
	});

	it("drops a code that is free text", () => {
		const error = Object.assign(new Error("x"), {
			code: "ECONN user=ana",
			status: "500",
		});
		expect(errorSummary(error)).toEqual({ name: "Error", code: undefined });
	});

	it("does not throw for a hostile error", () => {
		const hostile = new Proxy(
			{},
			{
				get() {
					throw new Error("getter");
				},
				getPrototypeOf() {
					throw new Error("prototype");
				},
			},
		);
		expect(() => errorSummary(hostile)).not.toThrow();
		expect(() => errorSummary(null)).not.toThrow();
		expect(() => errorSummary("text")).not.toThrow();
	});
});
