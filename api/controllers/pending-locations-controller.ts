import { Request, Response } from "express";
import { positiveId } from "api/lib/positive-id.js";
import { logger } from "api/lib/logger.js";
import {
	validateGithubToken,
	validateGoogleToken,
} from "api/middleware/token-validation.js";
import { isStoredImageUrl } from "api/lib/stored-image-url.js";
import { getBearerToken, validSession } from "api/lib/session.js";
import { mobileProviderUserId } from "api/lib/user-auth.js";
import { PendingLocationsCreateService } from "api/services/pending-locations/create.js";
import { PendingLocationsRetrieveService } from "api/services/pending-locations/retrieve.js";
import { PendingLocationsDeleteService } from "api/services/pending-locations/delete.js";
import { verifyAdminRequest } from "api/lib/admin-auth.js";
import { dbErrorSummary, prismaErrorCode } from "api/lib/db-error.js";
import { SessionEndedError } from "api/repositories/pending-locations-repository.js";

export class PendingLocationsController {
	async getAllPendingLocations(req: Request, res: Response) {
		// The queue holds the contact and the address that a person sent and
		// that no admin checked yet. Only the admin reads it.
		const admin = await verifyAdminRequest(req.headers.authorization);
		if (!admin.ok) {
			return res.status(admin.status).json({ message: admin.message });
		}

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
			logger.error(
				{ db: dbErrorSummary(error) },
				"GET /pending-locations failed",
			);
			res.status(500).json({
				message:
					"Error: Unable to load the pending locations, please try again.",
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
		const session = access_token ? null : await validSession(req);

		if (!access_token && !session) {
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

		// ADR-002: the approval awards the website author when the same
		// GitHub user has a mobile account. Other sign-ins store no author.
		const author =
			session?.subject && mobileProviderUserId(session.subject)
				? { subject: session.subject, tokenHash: session.tokenHash }
				: undefined;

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
				author,
			);
			res.status(200).json({
				message: response.message,
				payload: response.payload,
			});
		} catch (error) {
			if (error instanceof SessionEndedError) {
				return res.status(401).json({ message: "Unauthorized" });
			}
			if (prismaErrorCode(error) === "P2002") {
				return res.status(409).json({
					message:
						"Error: This location is already waiting for review.",
				});
			}
			logger.error(
				{ db: dbErrorSummary(error) },
				"POST /pending-locations failed",
			);
			res.status(500).json({
				message: "Error: Could not create pending location.",
			});
		}
	}

	async deletePendingLocation(req: Request, res: Response) {
		const admin = await verifyAdminRequest(req.headers.authorization);
		if (!admin.ok) {
			return res.status(admin.status).json({ message: admin.message });
		}

		const id = positiveId(req.params.id);
		if (id === undefined) {
			return res
				.status(400)
				.json({ message: "Error: id must be a positive integer." });
		}

		try {
			const pendingLocationsDeleteService =
				new PendingLocationsDeleteService();
			const response =
				await pendingLocationsDeleteService.deletePendingLocationById(
					id,
				);
			res.status(200).json({
				message: response.message,
				payload: response.payload,
			});
		} catch (error) {
			if (prismaErrorCode(error) === "P2025") {
				return res.status(404).json({
					message: "Error: The pending location does not exist.",
				});
			}
			logger.error(
				{ db: dbErrorSummary(error) },
				"DELETE /pending-locations failed",
			);
			return res.status(500).json({
				message:
					"Error: Unable to delete the pending location, please try again.",
			});
		}
	}
}
