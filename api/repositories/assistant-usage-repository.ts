import { PrismaClient, type Prisma } from "@prisma/client";
import { AccountGoneError } from "api/repositories/achievements-repository.js";
import {
	LOCKED_TRANSACTION,
	isAccountGone,
	lockSubject,
} from "api/repositories/refresh-tokens-repository.js";

const prisma = new PrismaClient();

export const ASSISTANT_USER_DAILY_LIMIT = 5;

// Not a provider subject, so it never equals the lock of a person.
const QUOTA_LOCK = "assistant-quota";

// OpenRouter resets the free quota at 00:00 UTC, so the day is not the
// Brazilian day of brtDate().
function utcDay(): Date {
	return new Date(new Date().setUTCHours(0, 0, 0, 0));
}

async function deleteOldDays(tx: Prisma.TransactionClient, today: Date) {
	const old = { where: { day: { lt: today } } };
	await tx.assistantUsage.deleteMany(old);
	await tx.assistantDailyTotal.deleteMany(old);
}

export class AssistantUsageRepository {
	/**
	 * Counts 1 question for the user and for the app, or returns null and
	 * counts nothing when a limit is full. The caller gives the returned day
	 * to refund().
	 *
	 * The lock of the subject comes first, in the order of DELETE /me: without
	 * it, the insert waits for the deleted user while the cascade waits for an
	 * old row that this transaction deleted, and Postgres stops 1 of them.
	 */
	async claim(
		userId: string,
		subject: string,
		appDailyLimit: number,
	): Promise<Date | null> {
		try {
			return await prisma.$transaction(async (tx) => {
				await lockSubject(tx, subject);
				await lockSubject(tx, QUOTA_LOCK);
				const day = utcDay();
				await deleteOldDays(tx, day);

				const key = { userId_day: { userId, day } };
				const usage = await tx.assistantUsage.findUnique({
					where: key,
				});
				if ((usage?.count ?? 0) >= ASSISTANT_USER_DAILY_LIMIT) {
					return null;
				}
				const total = await tx.assistantDailyTotal.findUnique({
					where: { day },
				});
				if ((total?.count ?? 0) >= appDailyLimit) {
					return null;
				}

				await tx.assistantUsage.upsert({
					where: key,
					create: { userId, day, count: 1 },
					update: { count: { increment: 1 } },
				});
				await tx.assistantDailyTotal.upsert({
					where: { day },
					create: { day, count: 1 },
					update: { count: { increment: 1 } },
				});
				return day;
			}, LOCKED_TRANSACTION);
		} catch (error) {
			if (isAccountGone(error)) throw new AccountGoneError();
			throw error;
		}
	}

	// The refund uses the day of the claim. A call that starts before 00:00
	// UTC and fails after it must not lower the counts of the new day.
	async refund(userId: string, subject: string, day: Date) {
		await prisma.$transaction(async (tx) => {
			await lockSubject(tx, subject);
			await lockSubject(tx, QUOTA_LOCK);
			await deleteOldDays(tx, utcDay());
			const data = { count: { decrement: 1 } };
			await tx.assistantUsage.updateMany({
				where: { userId, day, count: { gt: 0 } },
				data,
			});
			await tx.assistantDailyTotal.updateMany({
				where: { day, count: { gt: 0 } },
				data,
			});
		}, LOCKED_TRANSACTION);
	}

	async deleteOldDays() {
		await prisma.$transaction(async (tx) => {
			await lockSubject(tx, QUOTA_LOCK);
			await deleteOldDays(tx, utcDay());
		}, LOCKED_TRANSACTION);
	}

	async listForUser(userId: string) {
		return await prisma.assistantUsage.findMany({
			where: { userId },
			select: { day: true, count: true },
			orderBy: { day: "asc" },
		});
	}
}
