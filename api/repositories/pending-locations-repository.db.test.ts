import { describe, expect, it } from "vitest";

// Runs only with a migrated throwaway database, for example:
// TEST_DATABASE_URL=postgresql://... npx vitest run pending-locations-repository.db
// The mock of the Prisma client ignores the where of a query, so only real
// rows show which published place and which author rows the checks count.
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("PendingLocationsRepository on Postgres", () => {
	async function load() {
		process.env.DATABASE_URL = url;
		const { PrismaClient } = await import("@prisma/client");
		const repo = await import("./pending-locations-repository.js");
		const { hashRefreshToken } = await import(
			"./refresh-tokens-repository.js"
		);
		return {
			prisma: new PrismaClient(),
			pending: new repo.PendingLocationsRepository(),
			PublishedLocationError: repo.PublishedLocationError,
			SuggestionLimitError: repo.SuggestionLimitError,
			MAX_PENDING_PER_AUTHOR: repo.MAX_PENDING_PER_AUTHOR,
			hashRefreshToken,
		};
	}
	type Loaded = Awaited<ReturnType<typeof load>>;

	const unique = () => crypto.randomUUID();

	async function session(db: Loaded) {
		const subject = `github:${Math.floor(Math.random() * 1e12)}`;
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

	function suggest(
		db: Loaded,
		name: string,
		coords: { latitude: number; longitude: number },
		author?: { subject: string; tokenHash: string },
	) {
		return db.pending.createPendingLocation(
			name,
			"shelter",
			"Rua A, 10",
			"555",
			coords,
			undefined,
			author,
		);
	}

	it("refuses a published place that stores its coords as text", async () => {
		const db = await load();
		const name = unique();
		await db.prisma.locations.create({
			data: {
				name,
				type: "shelter",
				address: "Rua A, 10",
				contact: "555",
				coords: { latitude: "-26.90", longitude: "-49.070" },
			},
		});
		const point = { latitude: -26.9, longitude: -49.07 };

		await expect(suggest(db, name, point)).rejects.toBeInstanceOf(
			db.PublishedLocationError,
		);
		await expect(
			suggest(db, name, point, await session(db)),
		).rejects.toBeInstanceOf(db.PublishedLocationError);
		const other = await suggest(db, name, { ...point, latitude: -26.91 });
		expect(other.id).toBeGreaterThan(0);
		await db.prisma.$disconnect();
	});

	it("counts only the rows of the author against the cap", async () => {
		const db = await load();
		const author = await session(db);
		const other = await session(db);
		await db.prisma.pendingLocations.createMany({
			data: Array.from({ length: db.MAX_PENDING_PER_AUTHOR - 1 }, () => ({
				name: unique(),
				type: "shelter",
				address: "Rua B, 1",
				contact: "555",
				coords: { latitude: 1, longitude: 2 },
				authorSubject: author.subject,
			})),
		});
		const point = { latitude: 1, longitude: 2 };

		expect((await suggest(db, unique(), point, author)).id).toBeGreaterThan(
			0,
		);
		await expect(
			suggest(db, unique(), point, author),
		).rejects.toBeInstanceOf(db.SuggestionLimitError);
		expect((await suggest(db, unique(), point, other)).id).toBeGreaterThan(
			0,
		);
		expect(
			await db.prisma.pendingLocations.count({
				where: { authorSubject: author.subject },
			}),
		).toBe(db.MAX_PENDING_PER_AUTHOR);
		await db.prisma.$disconnect();
	});
});
