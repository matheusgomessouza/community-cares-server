import { PrismaClient } from "@prisma/client";
import {
	LOCKED_TRANSACTION,
	lockSubject,
} from "api/repositories/refresh-tokens-repository.js";

const prisma = new PrismaClient();

export type SignInRecord = {
	provider: string;
	providerUserId: string;
	adultConfirmedOn: Date;
	adultTextVersion: string;
	rankingEligibleOn: Date | null;
};

export class UsersRepository {
	async recordSignIn(record: SignInRecord) {
		const { provider, providerUserId, rankingEligibleOn, ...confirmation } =
			record;
		return await prisma.user.upsert({
			where: { provider_providerUserId: { provider, providerUserId } },
			create: record,
			update: {
				...confirmation,
				// A GitHub answer without created_at must not erase the date
				// of an earlier sign-in.
				...(rankingEligibleOn ? { rankingEligibleOn } : {}),
			},
		});
	}

	async findByProvider(provider: string, providerUserId: string) {
		return await prisma.user.findUnique({
			where: { provider_providerUserId: { provider, providerUserId } },
		});
	}

	// ADR-002: the account and every session of the subject go in 1
	// transaction, the web sessions of the same GitHub user too. The lock
	// waits for a refresh, an event or an approval of the subject that
	// already started. The cascade removes the achievement rows.
	async deleteAccount(userId: string, subject: string) {
		await prisma.$transaction(async (tx) => {
			await lockSubject(tx, subject);
			await tx.refreshToken.deleteMany({ where: { subject } });
			await tx.pendingLocations.updateMany({
				where: { authorSubject: subject },
				data: { authorSubject: null },
			});
			await tx.user.deleteMany({ where: { id: userId } });
		}, LOCKED_TRANSACTION);
	}
}
