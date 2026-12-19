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
		const { RefreshTokensRepository, hashRefreshToken } = await import(
			"./refresh-tokens-repository.js"
		);
		return {
			prisma: new PrismaClient(),
			repo: new RefreshTokensRepository(),
			hashRefreshToken,
		};
	}

	async function token(sub: string) {
		return new jose.SignJWT({ sub })
			.setProtectedHeader({ alg: "HS256", typ: "refresh+jwt" })
			.setJti(crypto.randomUUID())
			.setIssuedAt()
			.setExpirationTime("30d")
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
