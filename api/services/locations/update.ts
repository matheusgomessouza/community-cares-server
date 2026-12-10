import { LocationsRepository } from "api/repositories/locations-repository.js";

export class LocationsUpdateService {
	async updateLocation(field: { id: number; type: string; info: string }) {
		const locationsRepository = new LocationsRepository();

		const location = await locationsRepository.updateLocation(field);

		return {
			message: "Location information successfully updated!",
			payload: location,
		};
	}
}
