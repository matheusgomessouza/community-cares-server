import { createHash } from "node:crypto";
import * as jose from "jose";
import { PrismaClient } from "@prisma/client";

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

export class RefreshTokensRepository {
	async save(token: string, userId?: string) {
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
				subject: userId ?? null,
				expiresAt: expiry,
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
	async consume(token: string) {
		const { count } = await prisma.refreshToken.deleteMany({
			where: {
				tokenHash: hashRefreshToken(token),
				expiresAt: { gt: new Date() },
			},
		});
		return count === 1;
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
