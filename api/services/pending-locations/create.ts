import {
	PendingLocationsRepository,
	type SuggestionAuthor,
} from "api/repositories/pending-locations-repository.js";

export class PendingLocationsCreateService {
	async createLocation(
		name: string,
		type: string,
		address: string,
		contact: string,
		coords: { latitude: number; longitude: number },
		image_url?: string,
		author?: SuggestionAuthor,
	) {
		const pendingLocationsRepository = new PendingLocationsRepository();

		const pendingLocation =
			await pendingLocationsRepository.createPendingLocation(
				name,
				type,
				address,
				contact,
				coords,
				image_url,
				author,
			);

		return {
			message: "Pending Location successfully created!",
			payload: pendingLocation,
		};
	}
}
