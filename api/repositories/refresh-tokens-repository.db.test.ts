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
		const {
			RefreshTokensRepository,
			hashRefreshToken,
			isAccountGone,
			lockSubject,
		} = await import("./refresh-tokens-repository.js");
		const { UsersRepository } = await import("./users-repository.js");
		return {
			prisma: new PrismaClient(),
			repo: new RefreshTokensRepository(),
			users: new UsersRepository(),
			hashRefreshToken,
			isAccountGone,
			lockSubject,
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

	type Loaded = Awaited<ReturnType<typeof load>>;

	async function account(users: Loaded["users"], providerUserId: string) {
		return await users.recordSignIn({
			provider: "github",
			providerUserId,
			adultConfirmedOn: new Date("2026-12-19T00:00:00Z"),
			adultTextVersion: "2026-12-19",
			rankingEligibleOn: null,
		});
	}

	async function rowsOf(prisma: Loaded["prisma"], subject: string) {
		const [{ tokens }] = await prisma.$queryRaw<
			{ tokens: number }[]
		>`SELECT count(*)::int AS tokens FROM "RefreshToken" WHERE subject = ${subject}`;
		return tokens;
	}

	const pause = (ms: number) =>
		new Promise((resolve) => setTimeout(resolve, ms));

	// Holds the lock of the subject until release() runs, so the test can
	// queue a refresh and DELETE /me in a known order behind it.
	function holdLock({ prisma, lockSubject }: Loaded, subject: string) {
		let release: () => void = () => undefined;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const held = prisma.$transaction(async (tx) => {
			await lockSubject(tx, subject);
			await gate;
		});
		return { held, release };
	}

	it("gives 1 new session to 1 of 20 parallel refreshes", async () => {
		const loaded = await load();
		const { prisma, repo } = loaded;
		const subject = "github:race";
		await prisma.refreshToken.deleteMany({ where: { subject } });
		const refresh = await token(subject);
		await repo.save(refresh, subject);

		const results = await Promise.all(
			Array.from({ length: 20 }, async () =>
				repo.rotate(refresh, await token(subject), subject),
			),
		);

		expect(results.filter(Boolean)).toHaveLength(1);
		expect(await rowsOf(prisma, subject)).toBe(1);
		await prisma.$disconnect();
	});

	it("gives no session to a web refresh that waits for DELETE /me", async () => {
		const loaded = await load();
		const { prisma, repo, users } = loaded;
		const subject = "github:9004";
		const { id } = await account(users, "9004");
		const web = await token(subject);
		await repo.save(web, subject);

		const lock = holdLock(loaded, subject);
		await pause(200);
		const deleting = users.deleteAccount(id, subject);
		await pause(200);
		const refreshing = repo.rotate(web, await token(subject), subject);
		await pause(200);
		lock.release();
		await lock.held;

		await deleting;
		expect(await refreshing).toBeNull();
		expect(await rowsOf(prisma, subject)).toBe(0);
		await prisma.$disconnect();
	});

	it("removes the new session of a web refresh that runs before DELETE /me", async () => {
		const loaded = await load();
		const { prisma, repo, users } = loaded;
		const subject = "github:9005";
		const { id } = await account(users, "9005");
		const web = await token(subject);
		await repo.save(web, subject);

		const lock = holdLock(loaded, subject);
		await pause(200);
		const refreshing = repo.rotate(web, await token(subject), subject);
		await pause(200);
		const deleting = users.deleteAccount(id, subject);
		await pause(200);
		lock.release();
		await lock.held;

		expect(await refreshing).toEqual({ accountId: null });
		await deleting;
		expect(await rowsOf(prisma, subject)).toBe(0);
		await prisma.$disconnect();
	});

	it("leaves no session after 20 rounds of refreshes in parallel with DELETE /me", async () => {
		const { prisma, repo, users } = await load();
		const left: number[] = [];
		for (let round = 0; round < 20; round++) {
			const subject = `github:${9100 + round}`;
			const { id } = await account(users, String(9100 + round));
			const web = await token(subject);
			const mobile = await token(subject);
			await repo.save(web, subject);
			await repo.save(mobile, subject, id);

			await Promise.allSettled([
				repo.rotate(web, await token(subject), subject),
				repo.rotate(mobile, await token(subject), subject),
				users.deleteAccount(id, subject),
			]);
			left.push(await rowsOf(prisma, subject));
		}

		expect(left.every((rows) => rows === 0)).toBe(true);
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
		expect(await rowsOf(prisma, subject)).toBe(0);
		await prisma.$disconnect();
	});

	it("does not give an expired token to a refresh", async () => {
		const { prisma, repo } = await load();
		const subject = "github:expired";
		const expired = await token(subject, Math.floor(Date.now() / 1000) + 1);
		await repo.save(expired, subject);
		await pause(1500);

		expect(
			await repo.rotate(expired, await token(subject), subject),
		).toBeNull();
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

	it("keeps 10 sessions after 20 parallel sign-ins of 1 subject", async () => {
		const { prisma, repo } = await load();
		const subject = "github:session-cap";
		await prisma.refreshToken.deleteMany({ where: { subject } });
		const tokens = await Promise.all(
			Array.from({ length: 20 }, () => token(subject)),
		);

		await Promise.all(tokens.map((refresh) => repo.save(refresh, subject)));

		expect(await rowsOf(prisma, subject)).toBe(10);
		await prisma.$disconnect();
	});
});
