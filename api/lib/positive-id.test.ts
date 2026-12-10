import { describe, expect, it } from "vitest";

import { positiveId } from "./positive-id.js";

describe("positiveId", () => {
	it.each([
		[1, 1],
		["1", 1],
		["10", 10],
		["9007199254740991", 9007199254740991],
	])("accepts %j", (value, id) => {
		expect(positiveId(value)).toBe(id);
	});

	it.each([
		"0x10",
		" 5 ",
		"5 ",
		"1e3",
		"010",
		"0",
		"-1",
		"+1",
		"1.0",
		"",
		"9007199254740993",
		"12345678901234567",
		0,
		-1,
		1.5,
		Number.NaN,
		null,
		undefined,
		[1],
		{},
	])("refuses %j", (value) => {
		expect(positiveId(value)).toBeUndefined();
	});
});
