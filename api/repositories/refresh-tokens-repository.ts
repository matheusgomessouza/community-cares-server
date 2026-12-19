import { createHash } from "node:crypto";
import * as jose from "jose";
import { PrismaClient } from "@prisma/client";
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
		await prisma.refreshToken.create({
			data: {
				tokenHash: hashRefreshToken(token),
				subject: subject ?? null,
				expiresAt: expiry,
				userId: accountId ?? null,
			},
		});
	}

	async revoke(token: string) {
		await prisma.refreshToken.deleteMany({
			where: { tokenHash: hashRefreshToken(token) },
		});
	}

	// 1 DELETE decides the race: when 2 refreshes send the same token at the
	// same time, Postgres gives the row to 1 of them and count 0 to the other.
	// The read before it only gives the account of the row; a row never
	// changes its account, so the read cannot give the wrong one.
	async consume(token: string): Promise<ConsumedToken | null> {
		const tokenHash = hashRefreshToken(token);
		const row = await prisma.refreshToken.findUnique({
			where: { tokenHash },
			select: { userId: true },
		});
		if (!row) return null;

		const { count } = await prisma.refreshToken.deleteMany({
			where: { tokenHash, expiresAt: { gt: new Date() } },
		});
		return count === 1 ? { accountId: row.userId } : null;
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
