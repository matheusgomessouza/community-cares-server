import { describe, expect, it } from "vitest";
import {
	PUBLIC_ACHIEVEMENT_IDS,
	RANKING_MIN_USERS,
	monthRange,
	rankMonth,
	type RankingRow,
} from "./ranking.js";

function row(
	userId: string,
	achievement: string,
	day: string,
	nickname = userId,
): RankingRow {
	return {
		userId,
		achievement,
		unlockedOn: new Date(`${day}T00:00:00.000Z`),
		nickname,
		nicknameKey: nickname.toLowerCase(),
	};
}

// 5 users with 10 points each, unlocked on different days.
function five(prefix = "u"): RankingRow[] {
	return [1, 2, 3, 4, 5].map((n) =>
		row(`${prefix}${n}`, "welcome", `2026-12-0${n}`),
	);
}

describe("PUBLIC_ACHIEVEMENT_IDS", () => {
	it("has no private aid achievement", () => {
		expect(PUBLIC_ACHIEVEMENT_IDS).not.toContain("meal_donor");
		expect(PUBLIC_ACHIEVEMENT_IDS).not.toContain("shelter_builder");
		expect(PUBLIC_ACHIEVEMENT_IDS).not.toContain("first_aid");
		expect(PUBLIC_ACHIEVEMENT_IDS).toHaveLength(7);
	});
});

describe("monthRange", () => {
	it("gives the current and the previous Brazilian month", () => {
		const today = new Date("2027-01-01T00:00:00.000Z");
		expect(monthRange(today, 0)).toEqual({
			month: "2027-01",
			start: new Date("2027-01-01T00:00:00.000Z"),
			end: new Date("2027-02-01T00:00:00.000Z"),
		});
		expect(monthRange(today, -1)).toEqual({
			month: "2026-12",
			start: new Date("2026-12-01T00:00:00.000Z"),
			end: new Date("2027-01-01T00:00:00.000Z"),
		});
	});
});

describe("rankMonth", () => {
	it("hides every entry and the own position below 5 users", () => {
		const rows = five().slice(0, RANKING_MIN_USERS - 1);
		expect(rankMonth("2026-12", rows, "u1")).toEqual({
			month: "2026-12",
			available: false,
			top: [],
			me: { position: null, points: 10 },
		});
	});

	it("shows the ranking from 5 users, with nickname and points only", () => {
		const result = rankMonth("2026-12", five(), "nobody");
		expect(result.available).toBe(true);
		expect(result.me).toBeNull();
		expect(result.top[0]).toEqual({
			position: 1,
			nickname: "u1",
			points: 10,
		});
		expect(Object.keys(result.top[0]).sort()).toEqual([
			"nickname",
			"points",
			"position",
		]);
	});

	it("sums the public points and skips a private or unknown achievement", () => {
		const rows = [
			...five(),
			row("u5", "mapper", "2026-12-10"),
			row("u5", "first_aid", "2026-12-10"),
			row("u5", "retired_id", "2026-12-10"),
		];
		expect(rankMonth("2026-12", rows, "u5").me).toEqual({
			position: 1,
			points: 60,
		});
	});

	it("gives equal points the same position and puts the earlier user first", () => {
		// The nickname order alone would put "amy" first.
		const rows = [
			row("late", "street_angel", "2026-12-20", "amy"),
			row("early", "street_angel", "2026-12-02", "zoe"),
			row("top", "mapper", "2026-12-03"),
			...five("x"),
		];
		const { top } = rankMonth("2026-12", rows, "late");
		expect(top.slice(0, 4)).toEqual([
			{ position: 1, nickname: "top", points: 50 },
			{ position: 2, nickname: "zoe", points: 25 },
			{ position: 2, nickname: "amy", points: 25 },
			{ position: 4, nickname: "x1", points: 10 },
		]);
	});

	it("orders a full tie by the nickname key", () => {
		const rows = [
			row("b", "welcome", "2026-12-01", "Bia"),
			row("a", "welcome", "2026-12-01", "ana"),
			...five("z").map((r) => ({
				...r,
				unlockedOn: new Date("2026-12-09"),
			})),
		];
		const names = rankMonth("2026-12", rows, "a").top.map(
			(e) => e.nickname,
		);
		expect(names.slice(0, 2)).toEqual(["ana", "Bia"]);
	});

	it("shows 10 entries and the own position outside the top 10", () => {
		const rows = Array.from({ length: 10 }, (_, n) =>
			row(`u${n}`, "mapper", `2026-12-${String(n + 1).padStart(2, "0")}`),
		);
		rows.push(row("me", "welcome", "2026-12-01"));
		const result = rankMonth("2026-12", rows, "me");
		expect(result.top).toHaveLength(10);
		expect(result.top.map((e) => e.nickname)).not.toContain("me");
		expect(result.me).toEqual({ position: 11, points: 10 });
	});
});
