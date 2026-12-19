import { describe, expect, it } from "vitest";
import { brtDate, isoDate } from "./brt-date.js";

describe("brtDate", () => {
	it("gives the Brazilian day, not the UTC day", () => {
		expect(isoDate(brtDate(new Date("2026-12-20T02:59:59Z")))).toBe(
			"2026-12-19",
		);
		expect(isoDate(brtDate(new Date("2026-12-20T03:00:00Z")))).toBe(
			"2026-12-20",
		);
	});

	it("gives midnight UTC, the value of a date column", () => {
		expect(brtDate(new Date("2026-12-19T15:30:00Z")).toISOString()).toBe(
			"2026-12-19T00:00:00.000Z",
		);
	});
});
