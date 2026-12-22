import { describe, expect, it } from "vitest";

// Runs only with a migrated throwaway database, for example:
// TEST_DATABASE_URL=postgresql://... npx vitest run ranking-repository.db
// The unique nickname key, the 30 day rule under a race, the consent rows and
// the ranking filters need real rows; a mock cannot show them.
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("RankingRepository on Postgres", () => {
	async function load() {
		process.env.DATABASE_URL = url;
		const { PrismaClient } = await import("@prisma/client");
		const ranking = await import("./ranking-repository.js");
		// The same specifier as ranking-repository.ts: vitest gives a relative
		// path its own module copy, and instanceof would fail.
		const { AccountGoneError } = await import(
			"api/repositories/achievements-repository.js"
		);
		const { UsersRepository } = await import("./users-repository.js");
		const { monthRange } = await import("api/lib/ranking.js");
		const { lockSubject } = await import(
			"api/repositories/refresh-tokens-repository.js"
		);
		return {
			prisma: new PrismaClient(),
			repo: new ranking.RankingRepository(),
			errors: { ...ranking, AccountGoneError },
			users: new UsersRepository(),
			monthRange,
			lockSubject,
		};
	}
	type Loaded = Awaited<ReturnType<typeof load>>;

	const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
	// 15:00 UTC is 12:00 in Brazil: the same day in both.
	const at = (iso: string) => new Date(`${iso}T15:00:00.000Z`);
	const name = () => `n${Math.floor(Math.random() * 1e9)}`;
	const year = 2100 + Math.floor(Math.random() * 7000);
	// rowsOfMonth reads every user of the database, also the users of an
	// earlier run, so a test checks the rows of its own users only.
	const rowsOf = async (
		db: Loaded,
		range: ReturnType<Loaded["monthRange"]>,
		today: Date,
		users: { user: { id: string } }[],
	) => {
		const ids = new Set(users.map(({ user }) => user.id));
		return (await db.repo.rowsOfMonth(range, today)).filter((row) =>
			ids.has(row.userId),
		);
	};

	async function account(
		db: Loaded,
		rankingEligibleOn: Date | null = day("2026-01-01"),
	) {
		const providerUserId = String(Math.floor(Math.random() * 1e12));
		const user = await db.users.recordSignIn({
			provider: "github",
			providerUserId,
			adultConfirmedOn: day("2026-12-19"),
			adultTextVersion: "2026-12-19",
			rankingEligibleOn,
		});
		return { user, subject: `github:${providerUserId}` };
	}

	async function ranked(db: Loaded, unlocks: [string, string][]) {
		const { user, subject } = await account(db);
		const nickname = name();
		await db.repo.setNickname(user.id, subject, nickname, nickname);
		await db.repo.setConsent(user.id, subject, true, "v1");
		for (const [achievement, on] of unlocks) {
			await db.prisma.achievementUnlock.create({
				data: {
					userId: user.id,
					achievement,
					catalogVersion: 1,
					unlockedOn: day(on),
				},
			});
		}
		return { user, subject, nickname };
	}

	const consents = (db: Loaded, userId: string) =>
		db.prisma.rankingConsent.findMany({
			where: { userId },
			orderBy: { at: "asc" },
			select: { optIn: true, textVersion: true },
		});

	it("keeps 30 days between 2 nickname changes", async () => {
		const db = await load();
		const { user, subject } = await account(db);
		const first = name();

		await db.repo.setNickname(
			user.id,
			subject,
			first,
			first,
			at("2031-01-01"),
		);
		const early = await db.repo
			.setNickname(user.id, subject, "Other", name(), at("2031-01-30"))
			.catch((error: unknown) => error);
		expect(early).toBeInstanceOf(db.errors.NicknameTooSoonError);
		expect((early as { changeOn: Date }).changeOn).toEqual(
			day("2031-01-31"),
		);

		const second = name();
		await expect(
			db.repo.setNickname(
				user.id,
				subject,
				second,
				second,
				at("2031-01-31"),
			),
		).resolves.toEqual({ nickname: second, setOn: day("2031-01-31") });
		const row = await db.prisma.user.findUnique({ where: { id: user.id } });
		expect(row).toMatchObject({ nickname: second, nicknameKey: second });
	});

	it("does not start the 30 days again for the same nickname", async () => {
		const db = await load();
		const { user, subject } = await account(db);
		const nickname = name();
		await db.repo.setNickname(
			user.id,
			subject,
			nickname,
			nickname,
			at("2031-02-01"),
		);

		await expect(
			db.repo.setNickname(
				user.id,
				subject,
				nickname,
				nickname,
				at("2031-02-10"),
			),
		).resolves.toEqual({ nickname, setOn: day("2031-02-01") });
	});

	it("refuses a nickname of another user, ignoring case, also in a race", async () => {
		const db = await load();
		const a = await account(db);
		const b = await account(db);
		const key = name();

		const results = await Promise.allSettled([
			db.repo.setNickname(a.user.id, a.subject, key.toUpperCase(), key),
			db.repo.setNickname(b.user.id, b.subject, key, key),
		]);

		const refused = results.filter(
			(result) => result.status === "rejected",
		);
		expect(refused).toHaveLength(1);
		expect((refused[0] as PromiseRejectedResult).reason).toBeInstanceOf(
			db.errors.NicknameTakenError,
		);
		expect(
			await db.prisma.user.count({ where: { nicknameKey: key } }),
		).toBe(1);
	});

	it("lets only 1 of 2 parallel changes of 1 user pass the 30 days", async () => {
		const db = await load();
		const { user, subject } = await account(db);
		const [x, y] = [name(), name()];

		const results = await Promise.allSettled([
			db.repo.setNickname(user.id, subject, x, x),
			db.repo.setNickname(user.id, subject, y, y),
		]);

		const refused = results.filter(
			(result) => result.status === "rejected",
		);
		expect(refused).toHaveLength(1);
		expect((refused[0] as PromiseRejectedResult).reason).toBeInstanceOf(
			db.errors.NicknameTooSoonError,
		);
	});

	it("needs a nickname and an old enough GitHub account to opt in", async () => {
		const db = await load();
		const plain = await account(db);
		await expect(
			db.repo.setConsent(plain.user.id, plain.subject, true, "v1"),
		).rejects.toBeInstanceOf(db.errors.NicknameRequiredError);

		for (const eligibleOn of [null, day("2031-03-02")]) {
			const young = await account(db, eligibleOn);
			const nickname = name();
			await db.repo.setNickname(
				young.user.id,
				young.subject,
				nickname,
				nickname,
			);
			const error = await db.repo
				.setConsent(
					young.user.id,
					young.subject,
					true,
					"v1",
					at("2031-03-01"),
				)
				.catch((reason: unknown) => reason);
			expect(error).toBeInstanceOf(db.errors.AccountTooNewError);
			expect((error as { eligibleOn: Date | null }).eligibleOn).toEqual(
				eligibleOn,
			);
		}
		expect(await consents(db, plain.user.id)).toEqual([]);
	});

	it("records a consent event only when the state or the opt-in text changes", async () => {
		const db = await load();
		const { user, subject } = await account(db);
		const nickname = name();
		await db.repo.setNickname(user.id, subject, nickname, nickname);

		await db.repo.setConsent(user.id, subject, false, "v1");
		await db.repo.setConsent(
			user.id,
			subject,
			true,
			"v1",
			at("2031-04-01"),
		);
		await db.repo.setConsent(
			user.id,
			subject,
			true,
			"v1",
			at("2031-04-02"),
		);
		await db.repo.setConsent(
			user.id,
			subject,
			true,
			"v2",
			at("2031-04-03"),
		);
		await db.repo.setConsent(
			user.id,
			subject,
			false,
			"v2",
			at("2031-04-04"),
		);
		await db.repo.setConsent(
			user.id,
			subject,
			false,
			"v2",
			at("2031-04-05"),
		);

		expect(await consents(db, user.id)).toEqual([
			{ optIn: true, textVersion: "v1" },
			{ optIn: true, textVersion: "v2" },
			{ optIn: false, textVersion: "v2" },
		]);
		const row = await db.prisma.user.findUnique({ where: { id: user.id } });
		expect(row?.rankingOptIn).toBe(false);
		expect(await db.repo.lastConsent(user.id)).toEqual({
			optIn: false,
			textVersion: "v2",
		});
	});

	it("records the text of the last opt-in for an opt-out without a known text", async () => {
		const db = await load();
		const { user, subject } = await ranked(db, []);

		await db.repo.setConsent(user.id, subject, false, null);

		expect(await consents(db, user.id)).toEqual([
			{ optIn: true, textVersion: "v1" },
			{ optIn: false, textVersion: "v1" },
		]);
	});

	it("lets a user without a nickname or a known age opt out", async () => {
		const db = await load();
		const { user, subject } = await ranked(db, []);
		await db.prisma.user.update({
			where: { id: user.id },
			data: {
				nickname: null,
				nicknameKey: null,
				rankingEligibleOn: null,
			},
		});

		await db.repo.setConsent(user.id, subject, false, "v1");

		const row = await db.prisma.user.findUnique({ where: { id: user.id } });
		expect(row?.rankingOptIn).toBe(false);
	});

	it("reads the public unlocks of the month of the users in the ranking only", async () => {
		const db = await load();
		const today = day(`${year}-06-15`);
		const june = db.monthRange(today, 0);
		const may = db.monthRange(today, -1);
		const inside = await ranked(db, [
			["welcome", `${year}-06-01`],
			["first_aid", `${year}-06-02`],
			["guide", `${year}-05-31`],
			["mapper", `${year}-07-01`],
		]);
		const out = await ranked(db, [["welcome", `${year}-06-03`]]);
		await db.repo.setConsent(out.user.id, out.subject, false, "v1");
		const reset = await ranked(db, [["welcome", `${year}-06-04`]]);
		await db.repo.resetNickname(reset.nickname);
		const young = await ranked(db, [["welcome", `${year}-06-05`]]);
		await db.prisma.user.update({
			where: { id: young.user.id },
			data: { rankingEligibleOn: day(`${year}-06-16`) },
		});

		const all = [inside, out, reset, young];
		const juneRows = await rowsOf(db, june, today, all);
		expect(juneRows).toEqual([
			{
				userId: inside.user.id,
				achievement: "welcome",
				unlockedOn: day(`${year}-06-01`),
				nickname: inside.nickname,
				nicknameKey: inside.nickname,
			},
		]);
		const mayRows = await rowsOf(db, may, today, all);
		expect(mayRows.map((row) => row.achievement)).toEqual(["guide"]);
	});

	it("takes an opted-out user out of the past months too", async () => {
		const db = await load();
		const today = day(`${year}-11-10`);
		const october = db.monthRange(today, -1);
		const user = await ranked(db, [["welcome", `${year}-10-20`]]);
		expect(await rowsOf(db, october, today, [user])).toHaveLength(1);

		await db.repo.setConsent(user.user.id, user.subject, false, "v1");

		expect(await rowsOf(db, october, today, [user])).toEqual([]);
	});

	it("resets a nickname, frees it, and starts new 30 days for its owner", async () => {
		const db = await load();
		const owner = await account(db);
		const other = await account(db);
		const key = name();
		await db.repo.setNickname(
			owner.user.id,
			owner.subject,
			key,
			key,
			at("2031-09-01"),
		);

		// The last change is older than 30 days, so only the reset stops the
		// same nickname from coming back at once.
		expect(await db.repo.resetNickname(key, at("2031-12-01"))).toBe(true);
		expect(await db.repo.resetNickname(key)).toBe(false);
		const again = await db.repo
			.setNickname(
				owner.user.id,
				owner.subject,
				key,
				key,
				at("2031-12-02"),
			)
			.catch((error: unknown) => error);
		expect(again).toBeInstanceOf(db.errors.NicknameTooSoonError);
		expect((again as { changeOn: Date }).changeOn).toEqual(
			day("2031-12-31"),
		);

		await expect(
			db.repo.setNickname(other.user.id, other.subject, key, key),
		).resolves.toMatchObject({ nickname: key });
	});

	// A nickname change holds the lock of the subject between its read and
	// its write. The reset must wait for it, or the change would write a new
	// nickname after the reset, inside the new 30 days.
	it("waits for a nickname change of the same user before the reset", async () => {
		const db = await load();
		const { user, subject } = await account(db);
		const key = name();
		await db.repo.setNickname(user.id, subject, key, key);

		let released = false;
		const holder = db.prisma.$transaction(
			async (tx) => {
				await db.lockSubject(tx, subject);
				await new Promise((resolve) => setTimeout(resolve, 400));
				released = true;
			},
			{ timeout: 5000 },
		);
		await new Promise((resolve) => setTimeout(resolve, 100));
		const reset = db.repo
			.resetNickname(key)
			.then((done) => ({ done, afterRelease: released }));

		await holder;
		expect(await reset).toEqual({ done: true, afterRelease: true });
	});

	it("deletes the consent rows with the account and refuses a later change", async () => {
		const db = await load();
		const { user, subject } = await ranked(db, []);
		expect(await consents(db, user.id)).toHaveLength(1);

		await db.users.deleteAccount(user.id, subject);

		expect(await consents(db, user.id)).toEqual([]);
		await expect(
			db.repo.setConsent(user.id, subject, false, "v1"),
		).rejects.toBeInstanceOf(db.errors.AccountGoneError);
		await expect(
			db.repo.setNickname(user.id, subject, "Again", name()),
		).rejects.toBeInstanceOf(db.errors.AccountGoneError);
	});
});
