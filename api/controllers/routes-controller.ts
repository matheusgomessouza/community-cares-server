import type { NextFunction, Request, Response } from "express";
import { z } from "zod";
import { dbErrorSummary } from "api/lib/db-error.js";
import { logger } from "api/lib/logger.js";
import { LocationsRepository } from "api/repositories/locations-repository.js";
import {
	computeRoute,
	ROUTE_LOCALES,
	ROUTE_MODES,
	type LatLng,
	type RouteLocale,
	type RouteMode,
} from "api/services/routes/compute-route.js";

export const LIMIT_BODY = { reason: "limit" };
const UNAVAILABLE_BODY = { reason: "unavailable" };

// The destination is the id of a published place and not a free point, so
// the key of the server only draws routes to Community Cares places.
const bodySchema = z.object({
	origin: z.object({
		latitude: z.number().min(-90).max(90),
		longitude: z.number().min(-180).max(180),
	}),
	locationId: z.number().int().min(1).max(2_147_483_647),
	mode: z.enum(ROUTE_MODES),
	locale: z.enum(ROUTE_LOCALES),
});

type RouteRequest = {
	origin: LatLng;
	locationId: number;
	mode: RouteMode;
	locale: RouteLocale;
};

export class RoutesController {
	requireSwitch(_req: Request, res: Response, next: NextFunction) {
		if (
			process.env.ROUTES_ENABLED !== "true" ||
			!process.env.GOOGLE_ROUTES_API_KEY
		) {
			return res.status(503).json(UNAVAILABLE_BODY);
		}
		next();
	}

	validateBody(req: Request, res: Response, next: NextFunction) {
		const parsed = bodySchema.safeParse(req.body ?? {});
		if (!parsed.success) {
			return res.status(400).json({
				message:
					"Error: send origin with latitude and longitude, a locationId, a mode (walk, drive or transit) and a locale (en or pt-BR).",
			});
		}
		res.locals.routeRequest = parsed.data satisfies RouteRequest;
		next();
	}

	async answer(_req: Request, res: Response) {
		const { origin, locationId, mode, locale } = res.locals
			.routeRequest as RouteRequest;

		let destination: LatLng | null;
		try {
			destination = await new LocationsRepository().findCoords(
				locationId,
			);
		} catch (error) {
			logger.error(
				{ db: dbErrorSummary(error) },
				"Route destination read failed",
			);
			return res.status(503).json(UNAVAILABLE_BODY);
		}
		if (!destination) {
			return res.status(404).json({ reason: "no_location" });
		}

		const result = await computeRoute(
			process.env.GOOGLE_ROUTES_API_KEY as string,
			origin,
			destination,
			mode,
			locale,
		);
		if (result.ok) return res.status(200).json(result.route);
		if (result.failure === "no_route") {
			return res.status(404).json({ reason: "no_route" });
		}
		if (result.failure === "limit") return res.status(429).json(LIMIT_BODY);
		return res.status(503).json(UNAVAILABLE_BODY);
	}
}
