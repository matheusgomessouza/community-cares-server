import { Request, Response } from "express";
import { logger } from "api/lib/logger.js";
import {
	validateGithubToken,
	validateGoogleToken,
} from "api/middleware/token-validation.js";
import { isStoredImageUrl } from "api/lib/stored-image-url.js";
import { getBearerToken, hasValidSession } from "api/lib/session.js";
import { PendingLocationsCreateService } from "api/services/pending-locations/create.js";
import { PendingLocationsRetrieveService } from "api/services/pending-locations/retrieve.js";
import { PendingLocationsDeleteService } from "api/services/pending-locations/delete.js";
import { verifyAdminRequest } from "api/lib/admin-auth.js";

export class PendingLocationsController {
	async getAllPendingLocations(_: Request, res: Response) {
		try {
			const pendingLocationsRetrieveService =
				new PendingLocationsRetrieveService();
			const response =
				await pendingLocationsRetrieveService.retrieveAllPendingLocations();
			res.status(200).json({
				message: response.message,
				payload: response.payload,
			});
		} catch (error) {
			res.status(500).json({
				message: error instanceof Error ? error.message : error,
			});
		}
	}

	async createPendingLocation(req: Request, res: Response) {
		const { name, type, address, contact, coords, provider, image_url } =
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

		const access_token = getBearerToken(req);
		const hasSession = access_token ? false : await hasValidSession(req);

		if (!access_token && !hasSession) {
			return res.status(401).json({ message: "Unauthorized" });
		}

		if (access_token) {
			const tokenValidity =
				provider === "github"
					? await validateGithubToken(access_token)
					: await validateGoogleToken(access_token);

			if (tokenValidity !== 200) {
				return res.status(401).json({
					message:
						"Error: Could not create pending location. | Token expired",
				});
			}
		}

		try {
			const pendingLocationsCreateService =
				new PendingLocationsCreateService();

			const response = await pendingLocationsCreateService.createLocation(
				name,
				type,
				address,
				contact,
				coords,
				isStoredImageUrl(image_url) ? image_url : undefined,
			);
			res.status(200).json({
				message: response.message,
				payload: response.payload,
			});
		} catch (error) {
			res.status(500).json({
				message: error instanceof Error ? error.message : String(error),
			});
		}
	}

	async deletePendingLocation(req: Request, res: Response) {
		const id = req.params.id;

		const admin = await verifyAdminRequest(req.headers.authorization);
		if (!admin.ok) {
			return res.status(admin.status).json({ message: admin.message });
		}

		try {
			const pendingLocationsDeleteService =
				new PendingLocationsDeleteService();
			const response =
				await pendingLocationsDeleteService.deletePendingLocationById(
					Number(id),
				);
			res.status(200).json({
				message: response.message,
				payload: response.payload,
			});
		} catch (error) {
			logger.error(
				{ err: error },
				"Error on trying deleting a pending location",
			);
			return res.status(500).json({
				message: error instanceof Error ? error.message : String(error),
			});
		}
	}
}
