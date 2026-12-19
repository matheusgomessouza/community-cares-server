import { PrismaClient } from "@prisma/client";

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

	// ADR-002: the account and its sessions go in 1 transaction, so a failure
	// cannot leave a session that opens a deleted account. The subject also
	// covers the web sessions of the same GitHub user, which have no userId.
	async deleteAccount(userId: string, subject: string) {
		await prisma.$transaction([
			prisma.refreshToken.deleteMany({ where: { subject } }),
			prisma.user.deleteMany({ where: { id: userId } }),
		]);
	}
}
