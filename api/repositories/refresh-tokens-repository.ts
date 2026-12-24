import { createHash } from "node:crypto";
import * as jose from "jose";
import { PrismaClient } from "@prisma/client";
import type { Prisma } from "@prisma/client";
import { prismaErrorCode } from "api/lib/db-error.js";

const prisma = new PrismaClient();

export function hashRefreshToken(token: string): string {
	return createHash("sha256").update(token).digest("hex");
}

function expiresAt(token: string): Date | undefined {
	try {
		const { exp } = jose.decodeJwt(token);
		// exp is in seconds and Date.now() is in milliseconds. The old store
		// kept the seconds, so the second refresh of a session got 401.
		return typeof exp === "number" ? new Date(exp * 1000) : undefined;
	} catch {
		return undefined;
	}
}

export function isAccountGone(error: unknown) {
	return prismaErrorCode(error) === "P2003";
}

export type ConsumedToken = { accountId: string | null };

// A refresh and DELETE /me of the same subject take this lock, so 1 of them
// ends before the other starts. Without it, a refresh that deleted the old
// row before DELETE /me could insert the new row after it. The web sessions
// have no userId, so the foreign key cannot stop that insert.
export async function lockSubject(
	tx: Prisma.TransactionClient,
	subject: string,
) {
	const key = BigInt.asIntN(
		64,
		BigInt(
			`0x${createHash("sha256").update(subject).digest("hex").slice(0, 16)}`,
		),
	);
	await tx.$executeRaw`SELECT pg_advisory_xact_lock(${key})`;
}

// Interactive transactions wait 2 s for a connection by default. 20
// parallel refreshes of 1 subject wait for each other on the lock.
export const LOCKED_TRANSACTION = { maxWait: 5000, timeout: 10000 };

// A sign-in adds a row and the login limit counts per address only, so
// without a cap 1 account could fill the table and the GET /me answer. A
// refresh moves the expiry forward, so the earliest expiry is the session
// that went longest without use.
export const MAX_SESSIONS_PER_SUBJECT = 10;

export class RefreshTokensRepository {
	// accountId links the session to a mobile account. When DELETE /me runs
	// first, Postgres refuses the insert with P2003 (isAccountGone); when the
	// insert runs first, the cascade of the deletion removes the row.
	async save(token: string, subject?: string, accountId?: string | null) {
		const expiry = expiresAt(token);
		// createRefreshToken always sets exp. A row without an expiry would
		// be a session that never ends, so a token without exp is not stored
		// and the next refresh refuses it.
		if (!expiry) return;

		await prisma.refreshToken.deleteMany({
			where: { expiresAt: { lte: new Date() } },
		});
		const data = {
			tokenHash: hashRefreshToken(token),
			subject: subject ?? null,
			expiresAt: expiry,
			userId: accountId ?? null,
		};
		if (!subject) {
			await prisma.refreshToken.create({ data });
			return;
		}

		// The lock stops 2 parallel sign-ins from each counting the rows
		// without the row of the other and keeping 11.
		await prisma.$transaction(async (tx) => {
			await lockSubject(tx, subject);
			await tx.refreshToken.create({ data });
			// The new session is left out of the order, so a sign-in never
			// ends its own session, even when an old row expires later.
			const surplus = await tx.refreshToken.findMany({
				where: { subject, tokenHash: { not: data.tokenHash } },
				select: { tokenHash: true },
				orderBy: [{ expiresAt: "desc" }, { tokenHash: "asc" }],
				skip: MAX_SESSIONS_PER_SUBJECT - 1,
			});
			await tx.refreshToken.deleteMany({
				where: {
					tokenHash: { in: surplus.map((row) => row.tokenHash) },
				},
			});
		}, LOCKED_TRANSACTION);
	}

	async revoke(token: string) {
		await prisma.refreshToken.deleteMany({
			where: { tokenHash: hashRefreshToken(token) },
		});
	}

	// The old row goes and the new row comes in 1 transaction. When 2
	// refreshes send the same token, the lock makes the second one find no
	// row. A failure rolls back both steps, so the old token stays valid.
	async rotate(
		oldToken: string,
		newToken: string,
		subject: string,
	): Promise<ConsumedToken | null> {
		const expiry = expiresAt(newToken);
		if (!expiry) return null;

		return await prisma.$transaction(async (tx) => {
			await lockSubject(tx, subject);
			const tokenHash = hashRefreshToken(oldToken);
			const row = await tx.refreshToken.findUnique({
				where: { tokenHash },
				select: { userId: true, subject: true },
			});
			if (!row || row.subject !== subject) return null;

			const { count } = await tx.refreshToken.deleteMany({
				where: { tokenHash, expiresAt: { gt: new Date() } },
			});
			if (count !== 1) return null;

			await tx.refreshToken.create({
				data: {
					tokenHash: hashRefreshToken(newToken),
					subject,
					expiresAt: expiry,
					userId: row.userId,
				},
			});
			return { accountId: row.userId };
		}, LOCKED_TRANSACTION);
	}

	async listForSubject(subject: string) {
		return await prisma.refreshToken.findMany({
			where: { subject },
			select: { tokenHash: true, expiresAt: true },
			orderBy: { expiresAt: "asc" },
		});
	}

	async isRevoked(token: string) {
		const item = await prisma.refreshToken.findUnique({
			where: { tokenHash: hashRefreshToken(token) },
		});
		if (!item) return true;
		if (Date.now() >= item.expiresAt.getTime()) {
			await this.revoke(token);
			return true;
		}
		return false;
	}

	async revokeAllForUser(userId: string) {
		await prisma.refreshToken.deleteMany({ where: { subject: userId } });
	}
}
