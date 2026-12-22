import { PrismaClient } from "@prisma/client";
import { brtDate } from "api/lib/brt-date.js";
import { prismaErrorCode } from "api/lib/db-error.js";
import {
	PUBLIC_ACHIEVEMENT_IDS,
	type MonthRange,
	type RankingRow,
} from "api/lib/ranking.js";
import { AccountGoneError } from "api/repositories/achievements-repository.js";
import {
	LOCKED_TRANSACTION,
	lockSubject,
} from "api/repositories/refresh-tokens-repository.js";

const prisma = new PrismaClient();

// ADR-002: the user changes the nickname at most once every 30 days.
export const NICKNAME_CHANGE_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

export function nextNicknameChange(setOn: Date | null): Date | null {
	return setOn
		? new Date(setOn.getTime() + NICKNAME_CHANGE_DAYS * DAY_MS)
		: null;
}

// The date from which a nickname change is allowed, or null when it is
// allowed today.
export function nicknameChangeOn(setOn: Date | null, today: Date): Date | null {
	const next = nextNicknameChange(setOn);
	return next && next.getTime() > today.getTime() ? next : null;
}

// rankingEligibleOn is null when GitHub sent no creation date. Such an
// account cannot show its age, so it cannot join.
export function rankingEligible(eligibleOn: Date | null, today: Date): boolean {
	return eligibleOn !== null && eligibleOn.getTime() <= today.getTime();
}

export class NicknameTakenError extends Error {
	constructor() {
		super("Another user has this nickname.");
		this.name = "NicknameTakenError";
	}
}

export class NicknameTooSoonError extends Error {
	constructor(readonly changeOn: Date) {
		super("The nickname changed less than 30 days ago.");
		this.name = "NicknameTooSoonError";
	}
}

export class NicknameRequiredError extends Error {
	constructor() {
		super("The ranking needs a nickname.");
		this.name = "NicknameRequiredError";
	}
}

export class AccountTooNewError extends Error {
	constructor(readonly eligibleOn: Date | null) {
		super("The GitHub account is less than 30 days old.");
		this.name = "AccountTooNewError";
	}
}

export class RankingRepository {
	// The lock of the subject puts 2 changes of 1 user in sequence, so both
	// cannot pass the 30 day check. The unique key stops 2 users.
	async setNickname(
		userId: string,
		subject: string,
		nickname: string,
		key: string,
		now: Date = new Date(),
	): Promise<{ nickname: string; setOn: Date | null }> {
		const today = brtDate(now);
		return await prisma.$transaction(async (tx) => {
			await lockSubject(tx, subject);
			const user = await tx.user.findUnique({
				where: { id: userId },
				select: { nickname: true, nicknameSetOn: true },
			});
			if (!user) throw new AccountGoneError();
			if (user.nickname === nickname) {
				return { nickname, setOn: user.nicknameSetOn };
			}
			const changeOn = nicknameChangeOn(user.nicknameSetOn, today);
			if (changeOn) throw new NicknameTooSoonError(changeOn);

			try {
				await tx.user.update({
					where: { id: userId },
					data: { nickname, nicknameKey: key, nicknameSetOn: today },
				});
			} catch (error) {
				if (prismaErrorCode(error) === "P2002") {
					throw new NicknameTakenError();
				}
				throw error;
			}
			return { nickname, setOn: today };
		}, LOCKED_TRANSACTION);
	}

	/**
	 * Records a consent event only when it changes something: the opt-in
	 * state, or the text version of an opt-in. A 2nd opt-out, or a 2nd
	 * opt-in with the same text, adds no row. An opt-out without a known
	 * text version records the version of the last opt-in.
	 */
	async setConsent(
		userId: string,
		subject: string,
		optIn: boolean,
		textVersion: string | null,
		now: Date = new Date(),
	): Promise<void> {
		if (optIn && !textVersion) throw new Error("An opt-in needs a text.");
		const today = brtDate(now);
		await prisma.$transaction(async (tx) => {
			await lockSubject(tx, subject);
			const user = await tx.user.findUnique({
				where: { id: userId },
				select: {
					nickname: true,
					rankingOptIn: true,
					rankingEligibleOn: true,
				},
			});
			if (!user) throw new AccountGoneError();
			// The opt-out has no condition: the user can always leave.
			if (optIn && !user.nickname) throw new NicknameRequiredError();
			if (optIn && !rankingEligible(user.rankingEligibleOn, today)) {
				throw new AccountTooNewError(user.rankingEligibleOn);
			}

			const last = await tx.rankingConsent.findFirst({
				where: { userId },
				orderBy: [{ at: "desc" }, { id: "desc" }],
				select: { textVersion: true },
			});
			const same =
				user.rankingOptIn === optIn &&
				(!optIn || last?.textVersion === textVersion);
			if (same) return;

			await tx.user.update({
				where: { id: userId },
				data: { rankingOptIn: optIn },
			});
			await tx.rankingConsent.create({
				data: {
					userId,
					optIn,
					textVersion: textVersion ?? last?.textVersion ?? "unknown",
					at: now,
				},
			});
		}, LOCKED_TRANSACTION);
	}

	async lastConsent(userId: string) {
		return await prisma.rankingConsent.findFirst({
			where: { userId },
			orderBy: [{ at: "desc" }, { id: "desc" }],
			select: { optIn: true, textVersion: true },
		});
	}

	// GET /me returns every consent event of the user.
	async consentsForUser(userId: string) {
		return await prisma.rankingConsent.findMany({
			where: { userId },
			orderBy: [{ at: "asc" }, { id: "asc" }],
			select: { optIn: true, textVersion: true, at: true },
		});
	}

	// The public unlocks of the month of every user who is in the ranking
	// now: opted in, with a nickname, and old enough. The opt-out takes the
	// user out of every month, because no month is stored.
	async rowsOfMonth(range: MonthRange, today: Date): Promise<RankingRow[]> {
		const rows = await prisma.achievementUnlock.findMany({
			where: {
				unlockedOn: { gte: range.start, lt: range.end },
				achievement: { in: [...PUBLIC_ACHIEVEMENT_IDS] },
				user: {
					rankingOptIn: true,
					nickname: { not: null },
					nicknameKey: { not: null },
					rankingEligibleOn: { lte: today },
				},
			},
			select: {
				userId: true,
				achievement: true,
				unlockedOn: true,
				user: { select: { nickname: true, nicknameKey: true } },
			},
		});
		return rows.flatMap((row) =>
			row.user.nickname && row.user.nicknameKey
				? [
						{
							userId: row.userId,
							achievement: row.achievement,
							unlockedOn: row.unlockedOn,
							nickname: row.user.nickname,
							nicknameKey: row.user.nicknameKey,
						},
					]
				: [],
		);
	}

	// The owner moderation (ADR-002). The user stays opted in, but a user
	// with no nickname is out of the ranking. The reset starts new 30 days,
	// so the user cannot put the same nickname back at once. It takes the
	// lock of the subject: a change that read the user before the reset
	// would else write a new nickname after it, inside the new 30 days.
	async resetNickname(key: string, now: Date = new Date()): Promise<boolean> {
		return await prisma.$transaction(async (tx) => {
			const user = await tx.user.findUnique({
				where: { nicknameKey: key },
				select: { id: true, provider: true, providerUserId: true },
			});
			if (!user) return false;
			await lockSubject(tx, `${user.provider}:${user.providerUserId}`);
			const { count } = await tx.user.updateMany({
				where: { id: user.id, nicknameKey: key },
				data: {
					nickname: null,
					nicknameKey: null,
					nicknameSetOn: brtDate(now),
				},
			});
			return count > 0;
		}, LOCKED_TRANSACTION);
	}
}
