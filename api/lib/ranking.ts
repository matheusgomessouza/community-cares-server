import { ACHIEVEMENTS } from "api/lib/achievements-catalog.js";
import { isoDate } from "api/lib/brt-date.js";

// ADR-002: the ranking shows only when 5 or more opted-in users have points
// in the month, so a small group cannot tell who is who.
export const RANKING_MIN_USERS = 5;
export const RANKING_TOP = 10;

const POINTS = new Map(
	ACHIEVEMENTS.filter((achievement) => achievement.public).map(
		(achievement) => [achievement.id, achievement.points],
	),
);
export const PUBLIC_ACHIEVEMENT_IDS: readonly string[] = [...POINTS.keys()];

export type RankingRow = {
	userId: string;
	achievement: string;
	unlockedOn: Date;
	nickname: string;
	nicknameKey: string;
};

export type RankingEntry = {
	position: number;
	nickname: string;
	points: number;
};

export type MonthRanking = {
	month: string;
	available: boolean;
	top: RankingEntry[];
	me: { position: number | null; points: number } | null;
};

export type MonthRange = { month: string; start: Date; end: Date };

// today is a Brazilian date at midnight UTC (brtDate), so the month of the
// UTC fields is the Brazilian month.
export function monthRange(today: Date, offset: number): MonthRange {
	const start = new Date(
		Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + offset, 1),
	);
	const end = new Date(
		Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1),
	);
	return { month: isoDate(start).slice(0, 7), start, end };
}

/**
 * Sums the public points of each user in the month. Equal points share the
 * position (1, 2, 2, 4). Inside a tie, the user who reached the points first
 * comes first, then the nickname order, so the top 10 cut is stable.
 */
export function rankMonth(
	month: string,
	rows: readonly RankingRow[],
	requesterId: string,
): MonthRanking {
	const users = new Map<
		string,
		{ nickname: string; key: string; points: number; lastOn: number }
	>();
	for (const row of rows) {
		const points = POINTS.get(row.achievement);
		if (!points) continue;
		const user = users.get(row.userId) ?? {
			nickname: row.nickname,
			key: row.nicknameKey,
			points: 0,
			lastOn: 0,
		};
		user.points += points;
		user.lastOn = Math.max(user.lastOn, row.unlockedOn.getTime());
		users.set(row.userId, user);
	}

	const ordered = [...users.entries()].sort(
		([, a], [, b]) =>
			b.points - a.points ||
			a.lastOn - b.lastOn ||
			(a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
	);
	const positions: number[] = [];
	ordered.forEach(([, user], index) => {
		const previous = ordered[index - 1]?.[1];
		positions.push(
			previous && previous.points === user.points
				? positions[index - 1]
				: index + 1,
		);
	});

	const available = ordered.length >= RANKING_MIN_USERS;
	const mine = ordered.findIndex(([userId]) => userId === requesterId);
	return {
		month,
		available,
		top: available
			? ordered.slice(0, RANKING_TOP).map(([, user], index) => ({
					position: positions[index],
					nickname: user.nickname,
					points: user.points,
				}))
			: [],
		me:
			mine === -1
				? null
				: {
						position: available ? positions[mine] : null,
						points: ordered[mine][1].points,
					},
	};
}
