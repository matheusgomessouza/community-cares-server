import { PrismaClient } from "@prisma/client";
import { brtDate } from "api/lib/brt-date.js";
import { awardApprovedSuggestion } from "api/repositories/achievements-repository.js";
import {
	LOCKED_TRANSACTION,
	lockSubject,
} from "api/repositories/refresh-tokens-repository.js";

const prisma = new PrismaClient();

type LocationData = {
	name: string;
	type: string;
	address: string;
	contact: string;
	coords: { latitude: number; longitude: number };
	image_url?: string;
};

type LatLng = { latitude: number; longitude: number };

export function isLatLng(value: unknown): value is LatLng {
	const { latitude, longitude } = (value ?? {}) as Partial<LatLng>;
	return (
		typeof latitude === "number" &&
		typeof longitude === "number" &&
		Number.isFinite(latitude) &&
		Number.isFinite(longitude) &&
		Math.abs(latitude) <= 90 &&
		Math.abs(longitude) <= 180
	);
}

// The places in production store their coordinates as text ("-26.90"), and
// a row with numbers also counts. Number() refuses a partial number such as
// "12abc", and the empty text does not become 0.
export function toCoordinate(value: unknown): number {
	if (typeof value === "number") return value;
	if (typeof value === "string" && value.trim() !== "") return Number(value);
	return Number.NaN;
}

export class PendingLocationNotFoundError extends Error {
	constructor() {
		super("The pending location does not exist.");
		this.name = "PendingLocationNotFoundError";
	}
}

export class LocationsRepository {
	async getAllLocations() {
		return await prisma.locations.findMany();
	}

	// The select keeps ids, coords and image URLs out of the prompt that goes
	// to the model provider.
	async listForAssistant() {
		return await prisma.locations.findMany({
			select: { name: true, type: true, address: true, contact: true },
			orderBy: { id: "asc" },
		});
	}

	// coords is a Json column, so the reader checks the shape before a route
	// sends it to Google.
	async findCoords(id: number): Promise<LatLng | null> {
		const row = await prisma.locations.findUnique({
			where: { id },
			select: { coords: true },
		});
		const coords = row?.coords as
			| Record<string, unknown>
			| null
			| undefined;
		const point = {
			latitude: toCoordinate(coords?.latitude),
			longitude: toCoordinate(coords?.longitude),
		};
		return isLatLng(point) ? point : null;
	}

	async createLocation(data: LocationData) {
		return await prisma.locations.create({ data });
	}

	/**
	 * Approves a pending location. The new row and the removal of the pending
	 * row commit together: before, a failed delete left the pending row, and
	 * the next approval hit the unique key of the published location.
	 *
	 * The delete locks the pending row. A second approval of the same row
	 * waits for the first one, deletes 0 rows and stops before it creates a
	 * second location.
	 *
	 * ADR-002: the approval awards the author in the same transaction. The
	 * lock of the author comes before the delete, in the order of DELETE /me,
	 * which locks the subject and then clears the author of the pending row.
	 */
	async approvePendingLocation(pendingId: number, data: LocationData) {
		return await prisma.$transaction(async (tx) => {
			const pending = await tx.pendingLocations.findUnique({
				where: { id: pendingId },
				select: { authorSubject: true },
			});
			const author = pending?.authorSubject ?? null;
			if (author) await lockSubject(tx, author);

			const { count } = await tx.pendingLocations.deleteMany({
				where: { id: pendingId },
			});
			if (count !== 1) throw new PendingLocationNotFoundError();

			const location = await tx.locations.create({ data });
			if (author) await awardApprovedSuggestion(tx, author, brtDate());
			return location;
		}, LOCKED_TRANSACTION);
	}

	async updateLocation(field: { id: number; type: string; info: string }) {
		await prisma.locations.update({
			where: {
				id: Number(field.id),
			},
			data: {
				[field.type]: field.info,
			},
		});
	}
}
