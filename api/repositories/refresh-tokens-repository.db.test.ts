import * as jose from "jose";
import { describe, expect, it } from "vitest";

// Runs only with a migrated throwaway database, for example:
// TEST_DATABASE_URL=postgresql://... npx vitest run refresh-tokens-repository.db
// The fake in refresh-tokens-repository.test.ts cannot prove the race: only
// 2 DELETEs on 2 Postgres connections can.
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("RefreshTokensRepository on Postgres", () => {
	async function load() {
		process.env.DATABASE_URL = url;
		const { PrismaClient } = await import("@prisma/client");
		const { RefreshTokensRepository, hashRefreshToken, isAccountGone } =
			await import("./refresh-tokens-repository.js");
		const { UsersRepository } = await import("./users-repository.js");
		return {
			prisma: new PrismaClient(),
			repo: new RefreshTokensRepository(),
			users: new UsersRepository(),
			hashRefreshToken,
			isAccountGone,
		};
	}

	async function token(sub: string, expiresIn: string | number = "30d") {
		return new jose.SignJWT({ sub })
			.setProtectedHeader({ alg: "HS256", typ: "refresh+jwt" })
			.setJti(crypto.randomUUID())
			.setIssuedAt()
			.setExpirationTime(expiresIn)
			.sign(new TextEncoder().encode("db-test-secret"));
	}

	it("gives 1 token to 1 of 20 parallel refreshes", async () => {
		const { prisma, repo } = await load();
		const refresh = await token("github:race");
		await repo.save(refresh, "github:race");

		const results = await Promise.all(
			Array.from({ length: 20 }, () => repo.consume(refresh)),
		);

		expect(results.filter(Boolean)).toHaveLength(1);
		await prisma.$disconnect();
	});

	async function account(
		users: { recordSignIn: (record: never) => Promise<{ id: string }> },
		providerUserId: string,
	) {
		return await users.recordSignIn({
			provider: "github",
			providerUserId,
			adultConfirmedOn: new Date("2026-12-19T00:00:00Z"),
			adultTextVersion: "2026-12-19",
			rankingEligibleOn: null,
		} as never);
	}

	async function rowsOf(
		prisma: { $queryRaw: (...args: never[]) => Promise<unknown> },
		subject: string,
	) {
		const [{ tokens }] =
			(await prisma.$queryRaw`SELECT count(*)::int AS tokens FROM "RefreshToken" WHERE subject = ${subject}`) as never as [
				{ tokens: number },
			];
		return tokens;
	}

	it("refuses the session of a refresh that ends after DELETE /me", async () => {
		const { prisma, repo, users, isAccountGone } = await load();
		const subject = "github:9001";
		const { id } = await account(users, "9001");
		const old = await token(subject);
		await repo.save(old, subject, id);

		const consumed = await repo.consume(old);
		await users.deleteAccount(id, subject);
		const saving = repo.save(
			await token(subject),
			subject,
			consumed?.accountId,
		);

		const error = await saving.then(
			() => null,
			(reason: unknown) => reason,
		);
		expect(consumed).toEqual({ accountId: id });
		expect(isAccountGone(error)).toBe(true);
		expect(await rowsOf(prisma as never, subject)).toBe(0);
		await prisma.$disconnect();
	});

	it("removes the session of a refresh that ends before DELETE /me", async () => {
		const { prisma, repo, users } = await load();
		const subject = "github:9002";
		const { id } = await account(users, "9002");
		const old = await token(subject);
		await repo.save(old, subject, id);

		const consumed = await repo.consume(old);
		const fresh = await token(subject);
		await repo.save(fresh, subject, consumed?.accountId);
		await users.deleteAccount(id, subject);

		expect(await rowsOf(prisma as never, subject)).toBe(0);
		expect(await repo.consume(fresh)).toBeNull();
		await prisma.$disconnect();
	});

	it("refuses the session of a sign-in that ends after DELETE /me", async () => {
		const { prisma, repo, users, isAccountGone } = await load();
		const subject = "github:9003";
		const { id } = await account(users, "9003");

		await users.deleteAccount(id, subject);
		const error = await repo.save(await token(subject), subject, id).then(
			() => null,
			(reason: unknown) => reason,
		);

		expect(isAccountGone(error)).toBe(true);
		expect(await rowsOf(prisma as never, subject)).toBe(0);
		await prisma.$disconnect();
	});

	it("does not give an expired token to a refresh", async () => {
		const { prisma, repo } = await load();
		const expired = await token(
			"github:expired",
			Math.floor(Date.now() / 1000) + 1,
		);
		await repo.save(expired, "github:expired");
		await new Promise((resolve) => setTimeout(resolve, 1500));

		expect(await repo.consume(expired)).toBeNull();
		await prisma.$disconnect();
	});

	it("keeps only the hash in the table", async () => {
		const { prisma, repo, hashRefreshToken } = await load();
		const refresh = await token("github:hash");
		await repo.save(refresh, "github:hash");

		const rows = await prisma.$queryRaw<
			{ tokenHash: string }[]
		>`SELECT "tokenHash" FROM "RefreshToken" WHERE subject = 'github:hash'`;

		expect(rows).toEqual([{ tokenHash: hashRefreshToken(refresh) }]);
		expect(await repo.isRevoked(refresh)).toBe(false);
		await repo.revokeAllForUser("github:hash");
		expect(await repo.isRevoked(refresh)).toBe(true);
		await prisma.$disconnect();
	});
});
