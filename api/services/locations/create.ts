import { LocationsRepository } from "api/repositories/locations-repository.js";

export class LocationsCreateService {
	async createLocation(
		pendingId: number | undefined,
		name: string,
		type: string,
		address: string,
		contact: string,
		coords: { latitude: number; longitude: number },
		image_url?: string,
	) {
		const locationsRepository = new LocationsRepository();
		const data = { name, type, address, contact, coords, image_url };

		const location =
			pendingId === undefined
				? await locationsRepository.createLocation(data)
				: await locationsRepository.approvePendingLocation(
						pendingId,
						data,
					);

		return {
			message: "Location created successfully",
			payload: location,
		};
	}
}
