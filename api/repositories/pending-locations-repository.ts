import { Prisma, PrismaClient } from "@prisma/client";
import { toCoordinate } from "api/repositories/locations-repository.js";
import {
	LOCKED_TRANSACTION,
	lockSubject,
} from "api/repositories/refresh-tokens-repository.js";

const prisma = new PrismaClient();

// authorSubject stays out: ADR-002 lets no route return the author.
const PUBLIC_COLUMNS = {
	id: true,
	name: true,
	type: true,
	address: true,
	contact: true,
	coords: true,
	image_url: true,
	createdAt: true,
} as const;

export type SuggestionAuthor = { subject: string; tokenHash: string };

// The GET /me export lists every suggestion of the account, so the cap also
// bounds that answer. An approval or a rejection frees a place.
export const MAX_PENDING_PER_AUTHOR = 50;

export class SessionEndedError extends Error {
	constructor() {
		super("The session ended before the suggestion was saved.");
		this.name = "SessionEndedError";
	}
}

export class PublishedLocationError extends Error {
	constructor() {
		super("The location is already published.");
		this.name = "PublishedLocationError";
	}
}

export class SuggestionLimitError extends Error {
	constructor() {
		super("The author has too many suggestions waiting for review.");
		this.name = "SuggestionLimitError";
	}
}

// A published place stores its coordinates as text ("-26.90") and the site
// sends numbers, so the unique key of Locations never finds the two equal.
// This check compares the numbers.
async function isPublished(
	db: Pick<Prisma.TransactionClient, "locations">,
	name: string,
	address: string,
	coords: { latitude: number; longitude: number },
) {
	const rows = await db.locations.findMany({
		where: { name, address },
		select: { coords: true },
	});
	return rows.some((row) => {
		const stored = row.coords as Record<string, unknown> | null;
		return (
			toCoordinate(stored?.latitude) === coords.latitude &&
			toCoordinate(stored?.longitude) === coords.longitude
		);
	});
}

export class PendingLocationsRepository {
	async deletePendingLocationById(id: number) {
		await prisma.pendingLocations.delete({
			where: { id },
		});
	}

	async getAllPendingLocations() {
		return await prisma.pendingLocations.findMany({
			select: PUBLIC_COLUMNS,
		});
	}

	async createPendingLocation(
		name: string,
		type: string,
		address: string,
		contact: string,
		coords: {
			latitude: number;
			longitude: number;
		},
		image_url?: string,
		author?: SuggestionAuthor,
	) {
		const data = {
			name,
			type,
			address,
			contact,
			coords,
			image_url,
			authorSubject: author?.subject,
		};
		if (!author) {
			if (await isPublished(prisma, name, address, coords)) {
				throw new PublishedLocationError();
			}
			return await prisma.pendingLocations.create({
				data,
				select: PUBLIC_COLUMNS,
			});
		}
		// DELETE /me locks the subject, deletes its sessions and clears the
		// author of every pending row. The session check of the controller
		// ran before that lock, so it runs again here: else a suggestion sent
		// during the deletion would keep the author of a deleted account.
		return await prisma.$transaction(async (tx) => {
			await lockSubject(tx, author.subject);
			const session = await tx.refreshToken.findUnique({
				where: { tokenHash: author.tokenHash },
				select: { expiresAt: true },
			});
			if (!session || session.expiresAt.getTime() <= Date.now()) {
				throw new SessionEndedError();
			}
			if (await isPublished(tx, name, address, coords)) {
				throw new PublishedLocationError();
			}
			// The lock of the subject makes the count and the insert atomic.
			const waiting = await tx.pendingLocations.count({
				where: { authorSubject: author.subject },
			});
			if (waiting >= MAX_PENDING_PER_AUTHOR) {
				throw new SuggestionLimitError();
			}
			return await tx.pendingLocations.create({
				data,
				select: PUBLIC_COLUMNS,
			});
		}, LOCKED_TRANSACTION);
	}
}
