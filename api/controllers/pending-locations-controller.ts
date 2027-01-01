import { Request, Response } from "express";
import { z } from "zod";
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
import {
	PublishedLocationError,
	SessionEndedError,
	SuggestionLimitError,
} from "api/repositories/pending-locations-repository.js";

// The same 4 types as the form of the site and the filters of the app.
export const SUGGESTION_TYPES = [
	"community-kitchen",
	"solidarity-kitchen",
	"shelter",
	"hospital",
] as const;

// Before this schema, the body went to the database as the client sent it:
// text of any size, and any JSON in coords.
const suggestionSchema = z.object({
	name: z.string().trim().min(1).max(200),
	type: z.enum(SUGGESTION_TYPES),
	address: z.string().trim().min(1).max(500),
	contact: z.string().trim().max(60),
	// The website sent (0, 0) when the user marked no point on the map
	// (website #43). No place of the project is at that point.
	coords: z
		.object({
			latitude: z.number().min(-90).max(90),
			longitude: z.number().min(-180).max(180),
		})
		.refine((coords) => coords.latitude !== 0 || coords.longitude !== 0),
});

// A copy of a suggestion that waits for review gets the same answer as a new
// suggestion, so the answer does not show that another person sent the place.
const SUGGESTION_RECEIVED = {
	message: "Pending Location successfully created!",
};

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
		const { provider, image_url } = req.body ?? {};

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

		// The schema runs before the token check, so an invalid body costs no
		// call to GitHub or Google.
		const parsed = suggestionSchema.safeParse(req.body ?? {});
		if (!parsed.success) {
			return res.status(400).json({
				message: `Error: send a name (up to 200 characters), a type (${SUGGESTION_TYPES.join(", ")}), an address (up to 500 characters), a contact (up to 60 characters) and coords with a latitude and a longitude, not the point (0, 0).`,
			});
		}
		const { name, type, address, contact, coords } = parsed.data;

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

			await pendingLocationsCreateService.createLocation(
				name,
				type,
				address,
				contact,
				coords,
				isStoredImageUrl(image_url) ? image_url : undefined,
				author,
			);
			res.status(200).json(SUGGESTION_RECEIVED);
		} catch (error) {
			if (error instanceof SessionEndedError) {
				return res.status(401).json({ message: "Unauthorized" });
			}
			if (error instanceof PublishedLocationError) {
				return res.status(409).json({
					message: "Error: This location is already on the map.",
				});
			}
			if (error instanceof SuggestionLimitError) {
				return res.status(429).json({
					message:
						"Error: Too many of your suggestions wait for review. Send a new one after the review.",
				});
			}
			if (prismaErrorCode(error) === "P2002") {
				logger.info("POST /pending-locations kept the queued copy");
				return res.status(200).json(SUGGESTION_RECEIVED);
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
