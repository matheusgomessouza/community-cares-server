import { Request, Response } from "express";
import { coordsSchema } from "api/lib/coords.js";
import { positiveId } from "api/lib/positive-id.js";
import { PendingLocationNotFoundError } from "api/repositories/locations-repository.js";
import { LocationsRetrieveService } from "api/services/locations/retrieve.js";
import { LocationsCreateService } from "api/services/locations/create.js";
import { isStoredImageUrl } from "api/lib/stored-image-url.js";
import { verifyAdminRequest } from "api/lib/admin-auth.js";
import { LocationsUpdateService } from "api/services/locations/update.js";
import { logger } from "api/lib/logger.js";
import { dbErrorSummary, prismaErrorCode } from "api/lib/db-error.js";

const EDITABLE_FIELDS = new Set([
	"name",
	"type",
	"address",
	"contact",
	"coords",
	"image_url",
]);

const COORDS_REFUSED = {
	message:
		"Error: coords must have a latitude from -90 to 90 and a longitude from -180 to 180, and must not be the point (0, 0).",
};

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
			logger.error(
				{ db: dbErrorSummary(error) },
				"GET /locations failed",
			);
			res.status(500).json({
				message:
					"Error: Unable to load the locations, please try again.",
			});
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

		// The admin approves a pending location with its id. Without an id the
		// route only publishes the location.
		const pendingId =
			id === undefined || id === null ? undefined : positiveId(id);
		if (pendingId === undefined && id !== undefined && id !== null) {
			return res
				.status(400)
				.json({ message: "Error: id must be a positive integer." });
		}

		// The approval writes the coords of the body, not the coords of the
		// pending row, so the check runs on both paths.
		const point = coordsSchema.safeParse(coords);
		if (!point.success) return res.status(400).json(COORDS_REFUSED);

		try {
			const locationsCreateService = new LocationsCreateService();
			const response = await locationsCreateService.createLocation(
				pendingId,
				name,
				type,
				address,
				contact,
				point.data,
				isStoredImageUrl(image_url) ? image_url : undefined,
			);
			res.status(201).json({
				message: response.message,
				payload: response.payload,
			});
		} catch (error) {
			const code = prismaErrorCode(error);
			if (code === "P2002") {
				return res
					.status(409)
					.json({ message: "Error: This location already exists." });
			}
			if (error instanceof PendingLocationNotFoundError) {
				return res.status(404).json({
					message: "Error: The pending location does not exist.",
				});
			}
			logger.error(
				{ db: dbErrorSummary(error) },
				"POST /locations failed",
			);
			res.status(500).json({
				message:
					"Error: Unable to create the location, please try again.",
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

		if (positiveId(field.id) === undefined) {
			return res.status(400).json({
				message: "Error: field.id must be a positive integer.",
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

		let update = field;
		if (field.type === "coords") {
			const point = coordsSchema.safeParse(field.info);
			if (!point.success) return res.status(400).json(COORDS_REFUSED);
			update = { ...field, info: point.data };
		}

		try {
			const locationsUpdateService = new LocationsUpdateService();
			const response =
				await locationsUpdateService.updateLocation(update);

			res.status(200).json({
				message: response.message,
				payload: response.payload,
			});
		} catch (error) {
			const code = prismaErrorCode(error);
			if (code === "P2025") {
				return res
					.status(404)
					.json({ message: "Error: The location does not exist." });
			}
			// A new name, address or coords can make a copy of another place.
			if (code === "P2002") {
				return res.status(409).json({
					message:
						"Error: Another location already has these values.",
				});
			}
			logger.error(
				{ db: dbErrorSummary(error) },
				"PATCH /locations failed",
			);
			res.status(500).json({
				message:
					"Error: Unable to update the location, please try again.",
			});
		}
	}
}
