import { describe, expect, it } from "vitest";
import {
	ACHIEVEMENTS,
	CATALOG_VERSION,
	earned,
	publicPoints,
	type Progress,
} from "api/lib/achievements-catalog.js";

const none: Progress = {
	usageDays: 0,
	approvedSuggestions: 0,
	placesOfType: {},
};
const byId = (id: string) => {
	const achievement = ACHIEVEMENTS.find((entry) => entry.id === id);
	if (!achievement) throw new Error(`no achievement ${id}`);
	return achievement;
};

describe("achievements catalog", () => {
	it("matches version 1 of ADR-002", () => {
		expect(CATALOG_VERSION).toBe(1);
		expect(
			ACHIEVEMENTS.map(({ id, points, public: shown }) => [
				id,
				points,
				shown,
			]),
		).toEqual([
			["welcome", 10, true],
			["guide", 10, true],
			["regular", 10, true],
			["committed", 25, true],
			["partner", 50, true],
			["street_angel", 25, true],
			["mapper", 50, true],
			["meal_donor", 0, false],
			["shelter_builder", 0, false],
			["first_aid", 0, false],
		]);
		expect(publicPoints(ACHIEVEMENTS.map((entry) => entry.id))).toBe(180);
	});

	it("unlocks each rule at its threshold and not before", () => {
		expect(earned(byId("welcome"), { ...none, event: "app_opened" })).toBe(
			true,
		);
		expect(earned(byId("welcome"), { ...none, event: "filter_used" })).toBe(
			false,
		);
		expect(earned(byId("guide"), { ...none, event: "filter_used" })).toBe(
			true,
		);
		expect(earned(byId("regular"), { ...none, usageDays: 2 })).toBe(false);
		expect(earned(byId("regular"), { ...none, usageDays: 3 })).toBe(true);
		expect(earned(byId("committed"), { ...none, usageDays: 7 })).toBe(true);
		expect(earned(byId("partner"), { ...none, usageDays: 29 })).toBe(false);
		expect(earned(byId("partner"), { ...none, usageDays: 30 })).toBe(true);
		expect(
			earned(byId("street_angel"), { ...none, approvedSuggestions: 1 }),
		).toBe(true);
		expect(
			earned(byId("mapper"), { ...none, approvedSuggestions: 2 }),
		).toBe(false);
		expect(
			earned(byId("mapper"), { ...none, approvedSuggestions: 3 }),
		).toBe(true);
		expect(
			earned(byId("meal_donor"), {
				...none,
				placesOfType: { "community-kitchen": 1 },
			}),
		).toBe(true);
		expect(
			earned(byId("first_aid"), {
				...none,
				placesOfType: { shelter: 1 },
			}),
		).toBe(false);
	});

	it("gives no points to a private achievement", () => {
		// ADR-002: the aid achievements show a badge only. Points on one of
		// them would put aid data in the ranking.
		for (const achievement of ACHIEVEMENTS.filter(
			(entry) => !entry.public,
		)) {
			expect(achievement.points).toBe(0);
		}
	});

	it("counts no private achievement in the points", () => {
		expect(
			publicPoints(["meal_donor", "shelter_builder", "first_aid"]),
		).toBe(0);
		expect(publicPoints(["welcome", "welcome", "unknown"])).toBe(10);
	});
});
