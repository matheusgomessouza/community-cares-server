import { describe, expect, it } from "vitest";

// Runs only with a migrated throwaway database, for example:
// TEST_DATABASE_URL=postgresql://... npx vitest run achievements-repository.db
// The unlock rules, the daily cap and the order of the locks need real rows
// and 2 Postgres connections; a mock cannot show a deadlock.
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("AchievementsRepository on Postgres", () => {
	async function load() {
		process.env.DATABASE_URL = url;
		const { PrismaClient } = await import("@prisma/client");
		const repo = await import("./achievements-repository.js");
		const { UsersRepository } = await import("./users-repository.js");
		const { LocationsRepository } = await import(
			"./locations-repository.js"
		);
		const { PendingLocationsRepository } = await import(
			"./pending-locations-repository.js"
		);
		const { lockSubject, hashRefreshToken } = await import(
			"./refresh-tokens-repository.js"
		);
		const { SessionEndedError } = await import(
			"./pending-locations-repository.js"
		);
		return {
			prisma: new PrismaClient(),
			achievements: new repo.AchievementsRepository(),
			AccountGoneError: repo.AccountGoneError,
			UnknownPlaceError: repo.UnknownPlaceError,
			FILTER_USES_PER_DAY: repo.FILTER_USES_PER_DAY,
			users: new UsersRepository(),
			locations: new LocationsRepository(),
			pending: new PendingLocationsRepository(),
			lockSubject,
			hashRefreshToken,
			SessionEndedError,
		};
	}
	type Loaded = Awaited<ReturnType<typeof load>>;

	const coords = { latitude: 1, longitude: 2 };
	const unique = () => crypto.randomUUID();
	const pause = (ms: number) =>
		new Promise((resolve) => setTimeout(resolve, ms));

	async function account(db: Loaded) {
		const providerUserId = String(Math.floor(Math.random() * 1e12));
		const user = await db.users.recordSignIn({
			provider: "github",
			providerUserId,
			adultConfirmedOn: new Date("2026-12-19T00:00:00Z"),
			adultTextVersion: "2026-12-19",
			rankingEligibleOn: null,
		});
		return { user, subject: `github:${providerUserId}` };
	}

	async function place(db: Loaded, type: string) {
		return await db.prisma.locations.create({
			data: {
				name: unique(),
				type,
				address: "1 St",
				contact: "555",
				coords,
			},
		});
	}

	async function suggestion(db: Loaded, authorSubject?: string) {
		return await db.prisma.pendingLocations.create({
			data: {
				name: unique(),
				type: "shelter",
				address: "1 St",
				contact: "555",
				coords,
				authorSubject,
			},
		});
	}

	const approve = (db: Loaded, id: number) =>
		db.locations.approvePendingLocation(id, {
			name: unique(),
			type: "shelter",
			address: "1 St",
			contact: "555",
			coords,
		});

	async function unlocks(db: Loaded, userId: string) {
		const rows = await db.prisma.achievementUnlock.findMany({
			where: { userId },
			select: { achievement: true },
		});
		return rows.map((row) => row.achievement).sort();
	}

	async function session(db: Loaded, subject: string) {
		const tokenHash = db.hashRefreshToken(unique());
		await db.prisma.refreshToken.create({
			data: {
				tokenHash,
				subject,
				expiresAt: new Date(Date.now() + 3_600_000),
			},
		});
		return { subject, tokenHash };
	}

	const ids = (result: { unlocked: { id: string }[] }) =>
		result.unlocked.map((achievement) => achievement.id);

	it("unlocks Welcome on the 1st app_opened only", async () => {
		const db = await load();
		const { user, subject } = await account(db);

		const first = await db.achievements.recordEvent(user.id, subject, {
			type: "app_opened",
		});
		const second = await db.achievements.recordEvent(user.id, subject, {
			type: "app_opened",
		});

		expect(ids(first)).toEqual(["welcome"]);
		expect(ids(second)).toEqual([]);
		expect(await unlocks(db, user.id)).toEqual(["welcome"]);
	});

	it("counts each Brazil day once and unlocks Regular on the 3rd day", async () => {
		const db = await load();
		const { user, subject } = await account(db);
		const open = (iso: string) =>
			db.achievements.recordEvent(
				user.id,
				subject,
				{ type: "app_opened" },
				new Date(iso),
			);

		await open("2026-12-01T15:00:00Z");
		// 01:30 UTC is 22:30 of the day before in Brazil. In UTC these 3
		// events would fall on 3 days and unlock Regular too early.
		await open("2026-12-02T01:30:00Z");
		await open("2026-12-02T15:00:00Z");
		const lateDay2 = await open("2026-12-03T02:00:00Z");
		const day3 = await open("2026-12-03T15:00:00Z");

		expect(ids(lateDay2)).toEqual([]);
		expect(ids(day3)).toEqual(["regular"]);
		const days = await db.prisma.usageDay.findMany({
			where: { userId: user.id },
			orderBy: { day: "asc" },
		});
		expect(days.map((row) => row.day.toISOString().slice(0, 10))).toEqual([
			"2026-12-01",
			"2026-12-02",
			"2026-12-03",
		]);
	});

	it("caps the filter use per day and resets the count on a new day", async () => {
		const db = await load();
		const { user, subject } = await account(db);
		const filter = (iso: string) =>
			db.achievements.recordEvent(
				user.id,
				subject,
				{ type: "filter_used" },
				new Date(iso),
			);

		const results = [];
		for (let use = 0; use < db.FILTER_USES_PER_DAY + 1; use++) {
			results.push(await filter("2026-12-05T15:00:00Z"));
		}
		const nextDay = await filter("2026-12-06T15:00:00Z");

		expect(ids(results[0])).toEqual(["guide"]);
		expect(results.slice(0, -1).every((result) => result.counted)).toBe(
			true,
		);
		expect(results.at(-1)?.counted).toBe(false);
		expect(nextDay.counted).toBe(true);
		const counter = await db.prisma.user.findUniqueOrThrow({
			where: { id: user.id },
		});
		expect(counter.filterUseCount).toBe(1);
		expect(counter.filterUseOn?.toISOString().slice(0, 10)).toBe(
			"2026-12-06",
		);
	});

	it("unlocks each aid achievement from the type of the opened place", async () => {
		const db = await load();
		const { user, subject } = await account(db);
		const open = async (type: string) => {
			const { id } = await place(db, type);
			return ids(
				await db.achievements.recordEvent(user.id, subject, {
					type: "place_opened",
					placeId: id,
				}),
			);
		};

		expect(await open("park")).toEqual([]);
		expect(await open("community-kitchen")).toEqual(["meal_donor"]);
		expect(await open("shelter")).toEqual(["shelter_builder"]);
		expect(await open("hospital")).toEqual(["first_aid"]);
	});

	it("keeps 1 row per opened place", async () => {
		const db = await load();
		const { user, subject } = await account(db);
		const { id } = await place(db, "park");

		for (let open = 0; open < 3; open++) {
			await db.achievements.recordEvent(user.id, subject, {
				type: "place_opened",
				placeId: id,
			});
		}

		expect(
			await db.prisma.openedPlace.count({ where: { userId: user.id } }),
		).toBe(1);
	});

	it("waits for the lock of the subject before it writes", async () => {
		const db = await load();
		const { user, subject } = await account(db);
		let release!: () => void;
		const held = new Promise<void>((resolve) => (release = resolve));
		const blocker = db.prisma.$transaction(
			async (tx) => {
				await db.lockSubject(tx, subject);
				await held;
			},
			{ maxWait: 5000, timeout: 10000 },
		);
		await pause(100);

		const event = db.achievements.recordEvent(user.id, subject, {
			type: "app_opened",
		});
		await pause(300);
		const daysWhileHeld = await db.prisma.usageDay.count({
			where: { userId: user.id },
		});
		release();
		await blocker;
		await event;

		// DELETE /me holds the same lock, so an event cannot write between
		// its checks and the deletion.
		expect(daysWhileHeld).toBe(0);
		expect(
			await db.prisma.usageDay.count({ where: { userId: user.id } }),
		).toBe(1);
	});

	it("refuses an event for an account that DELETE /me removed", async () => {
		const db = await load();
		const { user, subject } = await account(db);
		await db.users.deleteAccount(user.id, subject);

		await expect(
			db.achievements.recordEvent(user.id, subject, {
				type: "app_opened",
			}),
		).rejects.toBeInstanceOf(db.AccountGoneError);
	});

	it("refuses a place that does not exist and writes nothing", async () => {
		const db = await load();
		const { user, subject } = await account(db);

		await expect(
			db.achievements.recordEvent(user.id, subject, {
				type: "place_opened",
				placeId: 2_000_000_000,
			}),
		).rejects.toBeInstanceOf(db.UnknownPlaceError);
		expect(
			await db.prisma.usageDay.count({ where: { userId: user.id } }),
		).toBe(0);
	});

	it("awards Welcome once when 10 events arrive together", async () => {
		const db = await load();
		const { user, subject } = await account(db);

		const results = await Promise.all(
			Array.from({ length: 10 }, () =>
				db.achievements.recordEvent(user.id, subject, {
					type: "app_opened",
				}),
			),
		);

		expect(results.flatMap(ids)).toEqual(["welcome"]);
		expect(await unlocks(db, user.id)).toEqual(["welcome"]);
	});

	it("awards Street angel on the 1st approval and Mapper on the 3rd", async () => {
		const db = await load();
		const { user, subject } = await account(db);
		const rows = [
			await suggestion(db, subject),
			await suggestion(db, subject),
			await suggestion(db, subject),
		];

		await approve(db, rows[0].id);
		expect(await unlocks(db, user.id)).toEqual(["street_angel"]);
		await approve(db, rows[1].id);
		await approve(db, rows[2].id);

		expect(await unlocks(db, user.id)).toEqual(["mapper", "street_angel"]);
		const record = await db.prisma.user.findUniqueOrThrow({
			where: { id: user.id },
		});
		expect(record.approvedSuggestions).toBe(3);
	});

	it("publishes the place of an author without a mobile account and awards nothing", async () => {
		const db = await load();
		const row = await suggestion(db, "github:999999999999999");

		const location = await approve(db, row.id);

		expect(location.id).toBeGreaterThan(0);
		expect(
			await db.prisma.pendingLocations.count({ where: { id: row.id } }),
		).toBe(0);
	});

	it("reads and creates pending rows without the author", async () => {
		const db = await load();
		const { subject } = await account(db);

		const created = await db.pending.createPendingLocation(
			unique(),
			"shelter",
			"1 St",
			"555",
			coords,
			undefined,
			await session(db, subject),
		);
		const all = await db.pending.getAllPendingLocations();

		expect(created).not.toHaveProperty("authorSubject");
		expect(all.some((row) => "authorSubject" in row)).toBe(false);
		const stored = await db.prisma.pendingLocations.findUniqueOrThrow({
			where: { id: created.id },
		});
		expect(stored.authorSubject).toBe(subject);
	});

	it("exports the content of the author's pending suggestions only", async () => {
		const db = await load();
		const { user, subject } = await account(db);
		const other = await account(db);
		const first = await suggestion(db, subject);
		const second = await suggestion(db, subject);
		await suggestion(db, other.subject);
		await suggestion(db);

		const { pendingSuggestions } = await db.achievements.exportForUser(
			user.id,
			subject,
		);

		expect(pendingSuggestions).toEqual(
			[first, second].map((row) => ({
				id: row.id,
				name: row.name,
				type: "shelter",
				address: "1 St",
				contact: "555",
				coords,
				image_url: null,
				createdAt: row.createdAt,
			})),
		);
	});

	it("DELETE /me removes every achievement row and clears the author", async () => {
		const db = await load();
		const { user, subject } = await account(db);
		const { id } = await place(db, "shelter");
		await db.achievements.recordEvent(user.id, subject, {
			type: "app_opened",
		});
		await db.achievements.recordEvent(user.id, subject, {
			type: "place_opened",
			placeId: id,
		});
		const row = await suggestion(db, subject);

		await db.users.deleteAccount(user.id, subject);

		const where = { where: { userId: user.id } };
		expect(await db.prisma.achievementUnlock.count(where)).toBe(0);
		expect(await db.prisma.usageDay.count(where)).toBe(0);
		expect(await db.prisma.openedPlace.count(where)).toBe(0);
		const pending = await db.prisma.pendingLocations.findUniqueOrThrow({
			where: { id: row.id },
		});
		expect(pending.authorSubject).toBeNull();
	});

	it("refuses a suggestion whose session DELETE /me removed while it waited", async () => {
		const db = await load();
		const { subject } = await account(db);
		const author = await session(db, subject);
		const name = unique();

		// The blocker plays DELETE /me: it holds the lock of the subject and
		// deletes the session. The suggestion checked the session before.
		let release!: () => void;
		const held = new Promise<void>((resolve) => (release = resolve));
		const deletion = db.prisma.$transaction(
			async (tx) => {
				await db.lockSubject(tx, subject);
				await tx.refreshToken.deleteMany({ where: { subject } });
				await held;
			},
			{ maxWait: 5000, timeout: 10000 },
		);
		await pause(100);
		const create = db.pending.createPendingLocation(
			name,
			"shelter",
			"1 St",
			"555",
			coords,
			undefined,
			author,
		);
		await pause(300);
		const rowsWhileHeld = await db.prisma.pendingLocations.count({
			where: { name },
		});
		release();
		await deletion;
		const outcome = await create.then(
			() => "saved",
			(error: unknown) => error,
		);

		expect(rowsWhileHeld).toBe(0);
		expect(outcome).toBeInstanceOf(db.SessionEndedError);
		expect(
			await db.prisma.pendingLocations.count({ where: { name } }),
		).toBe(0);
	});

	it("the approval waits for the lock of the author before it touches the pending row", async () => {
		const db = await load();
		const { subject } = await account(db);
		const row = await suggestion(db, subject);

		// DELETE /me holds the lock of the subject and then updates the
		// pending row. If the approval locked the row first, the 2 would wait
		// for each other.
		let release!: () => void;
		const held = new Promise<void>((resolve) => (release = resolve));
		const blocker = db.prisma.$transaction(
			async (tx) => {
				await db.lockSubject(tx, subject);
				await held;
			},
			{ maxWait: 5000, timeout: 10000 },
		);
		await pause(100);
		const approval = approve(db, row.id);
		await pause(300);

		const rowFree = await db.prisma.$transaction(async (tx) => {
			try {
				await tx.$queryRaw`SELECT id FROM "PendingLocations" WHERE id = ${row.id} FOR UPDATE NOWAIT`;
				return true;
			} catch {
				return false;
			}
		});
		release();
		await blocker;
		await approval;

		expect(rowFree).toBe(true);
	});

	it("an approval and DELETE /me together never deadlock or award a deleted account", async () => {
		const db = await load();
		for (let round = 0; round < 10; round++) {
			const { user, subject } = await account(db);
			const row = await suggestion(db, subject);

			const [approval, deletion] = await Promise.allSettled([
				approve(db, row.id),
				db.users.deleteAccount(user.id, subject),
			]);

			expect(approval.status).toBe("fulfilled");
			expect(deletion.status).toBe("fulfilled");
			expect(await unlocks(db, user.id)).toEqual([]);
		}
	});

	it("an event and DELETE /me together leave no rows and fail only as a gone account", async () => {
		const db = await load();
		for (let round = 0; round < 10; round++) {
			const { user, subject } = await account(db);

			const [event, deletion] = await Promise.allSettled([
				db.achievements.recordEvent(user.id, subject, {
					type: "app_opened",
				}),
				db.users.deleteAccount(user.id, subject),
			]);

			expect(deletion.status).toBe("fulfilled");
			if (event.status === "rejected") {
				expect(event.reason).toBeInstanceOf(db.AccountGoneError);
			}
			const where = { where: { userId: user.id } };
			expect(await db.prisma.achievementUnlock.count(where)).toBe(0);
			expect(await db.prisma.usageDay.count(where)).toBe(0);
		}
	});
});
