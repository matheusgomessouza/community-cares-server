import { describe, expect, it } from "vitest";

// Runs only with a migrated throwaway database, for example:
// TEST_DATABASE_URL=postgresql://... npx vitest run location-unique.db
// The 409 of POST /locations and POST /pending-locations depends on the unique
// index of the table. Until the migration 20261227180000 the index also held
// "id", and Postgres accepted every duplicate place.
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("unique place in Locations and PendingLocations", () => {
	async function load() {
		process.env.DATABASE_URL = url;
		const { PrismaClient } = await import("@prisma/client");
		const { prismaErrorCode } = await import("api/lib/db-error.js");
		return { prisma: new PrismaClient(), prismaErrorCode };
	}

	const place = () => ({
		name: `p${Math.floor(Math.random() * 1e9)}`,
		type: "health",
		address: "Rua A, 1",
		contact: "11 0000-0000",
		coords: { latitude: -23.5, longitude: -46.6 },
	});

	it.each(["locations", "pendingLocations"] as const)(
		"%s refuses a 2nd row with the same name, address and coords",
		async (table) => {
			const { prisma, prismaErrorCode } = await load();
			try {
				const data = place();
				const model = prisma[table] as unknown as {
					create(args: { data: typeof data }): Promise<unknown>;
				};
				await model.create({ data });
				const error = await model.create({ data }).catch((e: unknown) => e);
				expect(prismaErrorCode(error)).toBe("P2002");
				// jsonb compares the value, so the key order of coords does not
				// make a new place.
				const swapped = {
					...data,
					coords: { longitude: -46.6, latitude: -23.5 },
				};
				const again = await model
					.create({ data: swapped })
					.catch((e: unknown) => e);
				expect(prismaErrorCode(again)).toBe("P2002");
				const other = (await model.create({
					data: { ...data, address: "Rua A, 2" },
				})) as { id: number };
				// PATCH /locations edits 1 field; an edit that makes a copy of
				// another place must fail too.
				const edit = await (
					prisma[table] as unknown as {
						update(args: {
							where: { id: number };
							data: { address: string };
						}): Promise<unknown>;
					}
				)
					.update({ where: { id: other.id }, data: { address: data.address } })
					.catch((e: unknown) => e);
				expect(prismaErrorCode(edit)).toBe("P2002");
			} finally {
				await prisma.$disconnect();
			}
		},
	);
});
