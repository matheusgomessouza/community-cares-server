import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

// Runs only with a migrated throwaway database, for example:
// TEST_DATABASE_URL=postgresql://... npx vitest run assistant-usage-repository.db
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("AssistantUsageRepository on Postgres", () => {
	async function load() {
		process.env.DATABASE_URL = url;
		const { PrismaClient } = await import("@prisma/client");
		const { AssistantUsageRepository } = await import(
			"./assistant-usage-repository.js"
		);
		const { UsersRepository } = await import("./users-repository.js");
		const { lockSubject } = await import("./refresh-tokens-repository.js");
		return {
			prisma: new PrismaClient(),
			repo: new AssistantUsageRepository(),
			users: new UsersRepository(),
			lockSubject,
		};
	}

	let loaded: Awaited<ReturnType<typeof load>>;

	beforeAll(async () => {
		loaded = await load();
	});

	beforeEach(async () => {
		await loaded.prisma.assistantUsage.deleteMany();
		await loaded.prisma.assistantDailyTotal.deleteMany();
	});

	afterAll(async () => {
		await loaded?.prisma.$disconnect();
	});

	async function person(number: number) {
		const { id } = await loaded.users.recordSignIn({
			provider: "github",
			providerUserId: String(number),
			adultConfirmedOn: new Date("2026-12-19T00:00:00Z"),
			adultTextVersion: "2026-12-19",
			rankingEligibleOn: null,
		});
		return { id, subject: `github:${number}` };
	}

	async function counts() {
		const [usage, totals] = await Promise.all([
			loaded.prisma.assistantUsage.findMany(),
			loaded.prisma.assistantDailyTotal.findMany(),
		]);
		return {
			users: usage.reduce((sum, row) => sum + row.count, 0),
			app: totals.map((row) => row.count),
		};
	}

	it("counts 5 of 20 parallel questions of 1 user", async () => {
		const { id, subject } = await person(9500);

		const claims = await Promise.all(
			Array.from({ length: 20 }, () =>
				loaded.repo.claim(id, subject, 45),
			),
		);

		expect(claims.filter(Boolean)).toHaveLength(5);
		expect(await counts()).toEqual({ users: 5, app: [5] });
	});

	it("counts 45 of 46 parallel questions of 46 users", async () => {
		const people = await Promise.all(
			Array.from({ length: 46 }, (_, index) => person(9600 + index)),
		);

		const claims = await Promise.all(
			people.map(({ id, subject }) => loaded.repo.claim(id, subject, 45)),
		);

		expect(claims.filter(Boolean)).toHaveLength(45);
		expect(await counts()).toEqual({ users: 45, app: [45] });
	});

	it("gives back 1 question and never goes below 0", async () => {
		const { id, subject } = await person(9501);
		const day = (await loaded.repo.claim(id, subject, 45)) as Date;
		await loaded.repo.claim(id, subject, 45);

		await loaded.repo.refund(id, subject, day);
		expect(await counts()).toEqual({ users: 1, app: [1] });

		await Promise.all(
			Array.from({ length: 5 }, () =>
				loaded.repo.refund(id, subject, day),
			),
		);
		expect(await counts()).toEqual({ users: 0, app: [0] });
	});

	// Resolves when another transaction has the lock of the subject.
	async function holdLock(subject: string) {
		let release: () => void = () => undefined;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		let held: Promise<void> = Promise.resolve();
		await new Promise<void>((locked, failed) => {
			held = loaded.prisma.$transaction(async (tx) => {
				await loaded.lockSubject(tx, subject);
				locked();
				await gate;
			});
			held.catch(failed);
		});
		return async () => {
			release();
			await held;
		};
	}

	it.each([
		["claim", 1],
		["refund", 0],
	] as const)(
		"makes the %s wait for the lock of the subject",
		async (method, after) => {
			const { id, subject } = await person(9504);
			const day =
				method === "refund"
					? ((await loaded.repo.claim(id, subject, 45)) as Date)
					: undefined;
			const before = await counts();

			const release = await holdLock(subject);
			let finished = false;
			const running = (
				day
					? loaded.repo.refund(id, subject, day)
					: loaded.repo.claim(id, subject, 45)
			).finally(() => {
				finished = true;
			});
			try {
				await new Promise((resolve) => setTimeout(resolve, 300));
				expect(finished).toBe(false);
				expect(await counts()).toEqual(before);
			} finally {
				await release();
				await running;
			}

			expect(await counts()).toEqual({ users: after, app: [after] });
		},
		15_000,
	);

	it("deletes the rows of the days before today", async () => {
		const { id, subject } = await person(9502);
		const old = new Date("2026-01-01T00:00:00Z");
		const addOld = async () => {
			await loaded.prisma.assistantUsage.create({
				data: { userId: id, day: old, count: 5 },
			});
			await loaded.prisma.assistantDailyTotal.create({
				data: { day: old, count: 45 },
			});
		};

		await addOld();
		const day = await loaded.repo.claim(id, subject, 45);
		expect(day?.toISOString()).toBe(
			`${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`,
		);
		expect(await counts()).toEqual({ users: 1, app: [1] });

		await addOld();
		await loaded.repo.refund(id, subject, old);
		expect(await counts()).toEqual({ users: 1, app: [1] });

		await addOld();
		await loaded.repo.deleteOldDays();
		expect(await counts()).toEqual({ users: 1, app: [1] });
	});

	it("loses the usage rows with DELETE /me and keeps the app total", async () => {
		const { id, subject } = await person(9503);
		await loaded.repo.claim(id, subject, 45);

		await loaded.users.deleteAccount(id, subject);

		expect(await counts()).toEqual({ users: 0, app: [1] });
		await expect(loaded.repo.claim(id, subject, 45)).rejects.toMatchObject({
			name: "AccountGoneError",
		});
		expect(await counts()).toEqual({ users: 0, app: [1] });
	});
});
