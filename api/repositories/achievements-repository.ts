import { PrismaClient, type Prisma } from "@prisma/client";
import { brtDate } from "api/lib/brt-date.js";
import {
	ACHIEVEMENTS,
	CATALOG_VERSION,
	earned,
	type Achievement,
	type EventType,
	type Progress,
} from "api/lib/achievements-catalog.js";
import { mobileProviderUserId } from "api/lib/user-auth.js";
import {
	LOCKED_TRANSACTION,
	lockSubject,
} from "api/repositories/refresh-tokens-repository.js";

const prisma = new PrismaClient();

// ADR-002 caps the filter use per day. Only the first use unlocks an
// achievement, so the cap limits the writes of a script, not the points.
export const FILTER_USES_PER_DAY = 20;

export class AccountGoneError extends Error {
	constructor() {
		super("The account does not exist.");
		this.name = "AccountGoneError";
	}
}

export class UnknownPlaceError extends Error {
	constructor() {
		super("The place does not exist.");
		this.name = "UnknownPlaceError";
	}
}

export type AppEvent =
	| { type: Exclude<EventType, "place_opened"> }
	| { type: "place_opened"; placeId: number };

export type EventResult = { counted: boolean; unlocked: Achievement[] };

// The caller holds the lock of the subject, so 2 calls for 1 user cannot both
// see an achievement as new and award it twice.
async function unlockEarned(
	tx: Prisma.TransactionClient,
	userId: string,
	progress: Progress,
	today: Date,
): Promise<Achievement[]> {
	const owned = await tx.achievementUnlock.findMany({
		where: { userId },
		select: { achievement: true },
	});
	const have = new Set(owned.map((row) => row.achievement));
	const fresh = ACHIEVEMENTS.filter(
		(achievement) =>
			!have.has(achievement.id) && earned(achievement, progress),
	);
	if (fresh.length > 0) {
		await tx.achievementUnlock.createMany({
			data: fresh.map((achievement) => ({
				userId,
				achievement: achievement.id,
				catalogVersion: CATALOG_VERSION,
				unlockedOn: today,
			})),
		});
	}
	return fresh;
}

/**
 * Awards the suggestion achievements inside the approval transaction. The
 * caller must lock the subject before it deletes the pending row: DELETE /me
 * takes the same lock first, and the reverse order would deadlock.
 */
export async function awardApprovedSuggestion(
	tx: Prisma.TransactionClient,
	subject: string,
	today: Date,
): Promise<Achievement[]> {
	const providerUserId = mobileProviderUserId(subject);
	if (!providerUserId) return [];
	const user = await tx.user.findUnique({
		where: {
			provider_providerUserId: { provider: "github", providerUserId },
		},
		select: { id: true },
	});
	// A website author with no mobile account earns nothing, and the link
	// goes with the pending row.
	if (!user) return [];
	const { approvedSuggestions } = await tx.user.update({
		where: { id: user.id },
		data: { approvedSuggestions: { increment: 1 } },
		select: { approvedSuggestions: true },
	});
	const usageDays = await tx.usageDay.count({ where: { userId: user.id } });
	return await unlockEarned(
		tx,
		user.id,
		{ usageDays, approvedSuggestions, placesOfType: {} },
		today,
	);
}

export class AchievementsRepository {
	// The server dates the event on arrival (ADR-002). The app sends no date,
	// so a changed phone clock cannot add days.
	async recordEvent(
		userId: string,
		subject: string,
		event: AppEvent,
		now: Date = new Date(),
	): Promise<EventResult> {
		return await prisma.$transaction(async (tx) => {
			await lockSubject(tx, subject);
			const user = await tx.user.findUnique({
				where: { id: userId },
				select: {
					approvedSuggestions: true,
					filterUseOn: true,
					filterUseCount: true,
				},
			});
			// DELETE /me took the lock first and removed the account.
			if (!user) throw new AccountGoneError();
			const today = brtDate(now);

			let placeType: string | undefined;
			if (event.type === "place_opened") {
				const location = await tx.locations.findUnique({
					where: { id: event.placeId },
					select: { type: true },
				});
				if (!location) throw new UnknownPlaceError();
				placeType = location.type;
			}

			if (event.type === "filter_used") {
				const sameDay = user.filterUseOn?.getTime() === today.getTime();
				const uses = sameDay ? user.filterUseCount : 0;
				if (uses >= FILTER_USES_PER_DAY)
					return { counted: false, unlocked: [] };
				await tx.user.update({
					where: { id: userId },
					data: { filterUseOn: today, filterUseCount: uses + 1 },
				});
			}

			await tx.usageDay.createMany({
				data: [{ userId, day: today }],
				skipDuplicates: true,
			});
			const placesOfType: Record<string, number> = {};
			if (event.type === "place_opened" && placeType !== undefined) {
				await tx.openedPlace.createMany({
					data: [
						{ userId, locationId: event.placeId, openedOn: today },
					],
					skipDuplicates: true,
				});
				placesOfType[placeType] = await tx.openedPlace.count({
					where: { userId, location: { type: placeType } },
				});
			}
			const usageDays = await tx.usageDay.count({ where: { userId } });

			const unlocked = await unlockEarned(
				tx,
				userId,
				{
					event: event.type,
					usageDays,
					approvedSuggestions: user.approvedSuggestions,
					placesOfType,
				},
				today,
			);
			return { counted: true, unlocked };
		}, LOCKED_TRANSACTION);
	}

	async listForUser(userId: string) {
		const [unlocks, usageDays] = await Promise.all([
			prisma.achievementUnlock.findMany({
				where: { userId },
				select: { achievement: true, unlockedOn: true },
			}),
			prisma.usageDay.count({ where: { userId } }),
		]);
		return { unlocks, usageDays };
	}

	// GET /me returns every row that this repository keeps for the user.
	async exportForUser(userId: string, subject: string) {
		const [unlocks, usageDays, openedPlaces, pendingSuggestions] =
			await Promise.all([
				prisma.achievementUnlock.findMany({
					where: { userId },
					select: {
						achievement: true,
						catalogVersion: true,
						unlockedOn: true,
					},
					orderBy: { unlockedOn: "asc" },
				}),
				prisma.usageDay.findMany({
					where: { userId },
					select: { day: true },
					orderBy: { day: "asc" },
				}),
				prisma.openedPlace.findMany({
					where: { userId },
					select: { locationId: true, openedOn: true },
					orderBy: { openedOn: "asc" },
				}),
				prisma.pendingLocations.findMany({
					where: { authorSubject: subject },
					select: {
						id: true,
						name: true,
						type: true,
						address: true,
						contact: true,
						coords: true,
						image_url: true,
						createdAt: true,
					},
					orderBy: [{ createdAt: "asc" }, { id: "asc" }],
				}),
			]);
		return { unlocks, usageDays, openedPlaces, pendingSuggestions };
	}
}
