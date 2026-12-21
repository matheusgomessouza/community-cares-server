import { PrismaClient } from "@prisma/client";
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

export class SessionEndedError extends Error {
	constructor() {
		super("The session ended before the suggestion was saved.");
		this.name = "SessionEndedError";
	}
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
			return await tx.pendingLocations.create({
				data,
				select: PUBLIC_COLUMNS,
			});
		}, LOCKED_TRANSACTION);
	}
}
