import { Request, Response } from "express";
import { LocationsRetrieveService } from "api/services/locations/retrieve.js";
import { LocationsCreateService } from "api/services/locations/create.js";
import { isStoredImageUrl } from "api/lib/stored-image-url.js";
import { verifyAdminRequest } from "api/lib/admin-auth.js";
import { LocationsUpdateService } from "api/services/locations/update.js";

const EDITABLE_FIELDS = new Set([
	"name",
	"type",
	"address",
	"contact",
	"coords",
	"image_url",
]);

export class LocationsController {
	async getLocations(res: Response) {
		try {
			const locationsRetrieveService = new LocationsRetrieveService();
			const response =
				await locationsRetrieveService.retrieveAllLocations();

			res.status(200).json({
				message: response.message,
				payload: response.payload,
			});
		} catch (error) {
			res.status(500).json({ message: error });
		}
	}

	async createLocation(req: Request, res: Response) {
		const { id, name, type, address, contact, coords, image_url } =
			req.body;

		if (
			image_url !== undefined &&
			image_url !== null &&
			!isStoredImageUrl(image_url)
		) {
			return res.status(400).json({
				message: "Error: image_url must come from POST /uploads.",
			});
		}

		const admin = await verifyAdminRequest(req.headers.authorization);
		if (!admin.ok) {
			return res.status(admin.status).json({ message: admin.message });
		}

		try {
			const locationsCreateService = new LocationsCreateService();
			const response = await locationsCreateService.createLocation(
				id,
				name,
				type,
				address,
				contact,
				coords,
				isStoredImageUrl(image_url) ? image_url : undefined,
			);
			res.status(201).json({
				message: response.message,
				payload: response.payload,
			});
		} catch (error) {
			res.status(500).json({
				message: "Error on trying creating a location",
				messageError: error,
			});
		}
	}

	async updateLocation(req: Request, res: Response) {
		const { field } = req.body;

		const admin = await verifyAdminRequest(req.headers.authorization);
		if (!admin.ok) {
			return res.status(admin.status).json({ message: admin.message });
		}

		// The repository writes { [field.type]: field.info }, so field.type
		// must name an editable column, and image_url passes the same check as
		// POST /locations.
		if (
			!field ||
			typeof field.type !== "string" ||
			!EDITABLE_FIELDS.has(field.type)
		) {
			return res.status(400).json({
				message: `Error: field.type must be one of ${[...EDITABLE_FIELDS].join(", ")}.`,
			});
		}

		if (
			field.type === "image_url" &&
			field.info !== null &&
			!isStoredImageUrl(field.info)
		) {
			return res.status(400).json({
				message: "Error: image_url must come from POST /uploads.",
			});
		}

		try {
			const locationsUpdateService = new LocationsUpdateService();
			const response = await locationsUpdateService.updateLocation(field);

			res.status(200).json({
				message: response.message,
				payload: response.payload,
			});
		} catch (error) {
			res.status(500).json({
				message: "Error on trying updating location data",
				messageError: error,
			});
		}
	}
}
