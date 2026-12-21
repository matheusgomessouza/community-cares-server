import { PrismaClient } from "@prisma/client";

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
		authorSubject?: string,
	) {
		return await prisma.pendingLocations.create({
			data: {
				name,
				type,
				address,
				contact,
				coords,
				image_url,
				authorSubject,
			},
			select: PUBLIC_COLUMNS,
		});
	}
}
