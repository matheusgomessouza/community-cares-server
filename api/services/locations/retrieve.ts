import { LocationsRepository } from "api/repositories/locations-repository.js";

export class LocationsRetrieveService {
	async retrieveAllLocations() {
		const locationsRepository = new LocationsRepository();

		const locations = await locationsRepository.getAllLocations();

		return {
			message: "Locations retrieved successfully",
			payload: locations,
		};
	}
}
