import { PendingLocationsRepository } from "api/repositories/pending-locations-repository.js";

export class PendingLocationsRetrieveService {
	async retrieveAllPendingLocations() {
		const pendingLocationsRepository = new PendingLocationsRepository();

		const pendingLocations =
			await pendingLocationsRepository.getAllPendingLocations();

		return {
			message: "Pending locations retrieved successfully",
			payload: pendingLocations,
		};
	}
}
