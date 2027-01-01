import { z } from "zod";
import { logger } from "api/lib/logger.js";

export const ROUTES_TIMEOUT_MS = 8000;
const ROUTES_URL = "https://routes.googleapis.com/directions/v2:computeRoutes";

export const ROUTE_MODES = ["walk", "drive", "transit"] as const;
export type RouteMode = (typeof ROUTE_MODES)[number];

export const ROUTE_LOCALES = ["en", "pt-BR"] as const;
export type RouteLocale = (typeof ROUTE_LOCALES)[number];

export type LatLng = { latitude: number; longitude: number };

const TRAVEL_MODE: Record<RouteMode, string> = {
	walk: "WALK",
	drive: "DRIVE",
	transit: "TRANSIT",
};

// The mask asks only for what the app shows: the line and the total, and the
// steps of a transit route. Some fields move the call to a higher SKU.
const ROUTE_FIELDS = [
	"routes.duration",
	"routes.distanceMeters",
	"routes.polyline.encodedPolyline",
];
const TRANSIT_FIELDS = [
	"routes.legs.steps.travelMode",
	"routes.legs.steps.staticDuration",
	"routes.legs.steps.distanceMeters",
	"routes.legs.steps.transitDetails.headsign",
	"routes.legs.steps.transitDetails.stopCount",
	"routes.legs.steps.transitDetails.transitLine.name",
	"routes.legs.steps.transitDetails.transitLine.nameShort",
	"routes.legs.steps.transitDetails.transitLine.vehicle.type",
	"routes.legs.steps.transitDetails.stopDetails.departureStop.name",
	"routes.legs.steps.transitDetails.stopDetails.arrivalStop.name",
	"routes.legs.steps.transitDetails.localizedValues.departureTime.time.text",
];

export function fieldMask(mode: RouteMode): string {
	return [
		...ROUTE_FIELDS,
		...(mode === "transit" ? TRANSIT_FIELDS : []),
	].join(",");
}

// A Google duration is a string of seconds, such as "754s" or "12.5s".
const duration = z
	.string()
	.regex(/^\d+(\.\d+)?s$/)
	.transform((value) => Math.round(Number.parseFloat(value)));

const text = (max: number) =>
	z
		.string()
		.optional()
		.transform((value) => value?.trim().slice(0, max) || undefined);

const stepSchema = z.object({
	travelMode: z.string().optional(),
	staticDuration: duration.optional(),
	distanceMeters: z.number().int().nonnegative().optional(),
	transitDetails: z
		.object({
			headsign: text(120),
			stopCount: z.number().int().nonnegative().optional(),
			transitLine: z
				.object({
					name: text(120),
					nameShort: text(40),
					vehicle: z.object({ type: text(40) }).optional(),
				})
				.optional(),
			stopDetails: z
				.object({
					departureStop: z.object({ name: text(120) }).optional(),
					arrivalStop: z.object({ name: text(120) }).optional(),
				})
				.optional(),
			localizedValues: z
				.object({
					departureTime: z
						.object({
							time: z.object({ text: text(20) }).optional(),
						})
						.optional(),
				})
				.optional(),
		})
		.optional(),
});

// The request asks for no alternative and no intermediate point, so Google
// sends 1 route with 1 leg. A long drive has a few hundred steps. The limits
// stop an answer of another shape before the server copies it.
export const MAX_ROUTES = 5;
export const MAX_LEGS = 5;
export const MAX_STEPS = 1000;

const responseSchema = z.object({
	routes: z
		.array(
			z.object({
				duration,
				distanceMeters: z.number().int().nonnegative().default(0),
				polyline: z.object({
					encodedPolyline: z.string().min(1).max(100_000),
				}),
				legs: z
					.array(
						z.object({
							steps: z
								.array(stepSchema)
								.max(MAX_STEPS)
								.default([]),
						}),
					)
					.max(MAX_LEGS)
					.default([]),
			}),
		)
		.max(MAX_ROUTES)
		.default([]),
});

export type WalkStep = {
	kind: "walk";
	durationSeconds: number;
	distanceMeters: number;
};

export type TransitStep = {
	kind: "transit";
	vehicle?: string;
	line?: string;
	headsign?: string;
	departureStop?: string;
	arrivalStop?: string;
	departureTime?: string;
	stopCount?: number;
	durationSeconds: number;
};

export type RouteStep = WalkStep | TransitStep;

export type ComputedRoute = {
	mode: RouteMode;
	durationSeconds: number;
	distanceMeters: number;
	polyline: string;
	steps: RouteStep[];
};

export type RouteResult =
	| { ok: true; route: ComputedRoute }
	| { ok: false; failure: "no_route" | "limit" | "unavailable" };

type Step = z.infer<typeof stepSchema>;

// Google splits a walk into one step per street. The app shows one walk line
// between 2 rides, so the steps of a walk become one.
function transitSteps(steps: Step[]): RouteStep[] {
	const result: RouteStep[] = [];
	for (const step of steps) {
		const seconds = step.staticDuration ?? 0;
		if (step.travelMode === "TRANSIT" && step.transitDetails) {
			const details = step.transitDetails;
			result.push({
				kind: "transit",
				vehicle: details.transitLine?.vehicle?.type,
				line:
					details.transitLine?.nameShort ?? details.transitLine?.name,
				headsign: details.headsign,
				departureStop: details.stopDetails?.departureStop?.name,
				arrivalStop: details.stopDetails?.arrivalStop?.name,
				departureTime:
					details.localizedValues?.departureTime?.time?.text,
				stopCount: details.stopCount,
				durationSeconds: seconds,
			});
			continue;
		}
		const last = result.at(-1);
		if (last?.kind === "walk") {
			last.durationSeconds += seconds;
			last.distanceMeters += step.distanceMeters ?? 0;
		} else {
			result.push({
				kind: "walk",
				durationSeconds: seconds,
				distanceMeters: step.distanceMeters ?? 0,
			});
		}
	}
	return result;
}

/**
 * Asks Google for 1 route. The origin is the position of a person, so the log
 * never gets the coordinates, the request body or the answer.
 */
export async function computeRoute(
	key: string,
	origin: LatLng,
	destination: LatLng,
	mode: RouteMode,
	locale: RouteLocale,
): Promise<RouteResult> {
	const startedAt = Date.now();
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), ROUTES_TIMEOUT_MS);
	let status: number | undefined;

	const fail = (
		failure: "http" | "timeout" | "network" | "shape",
		result: "limit" | "unavailable" = "unavailable",
	): RouteResult => {
		logger.warn(
			{ routes: { mode, status, failure, ms: Date.now() - startedAt } },
			"Routes API call failed",
		);
		return { ok: false, failure: result };
	};

	try {
		const response = await fetch(ROUTES_URL, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"X-Goog-Api-Key": key,
				"X-Goog-FieldMask": fieldMask(mode),
			},
			body: JSON.stringify({
				origin: { location: { latLng: origin } },
				destination: { location: { latLng: destination } },
				travelMode: TRAVEL_MODE[mode],
				languageCode: locale,
				regionCode: "BR",
				units: "METRIC",
			}),
			signal: controller.signal,
		});
		status = response.status;
		if (!response.ok) {
			// An unread body keeps the connection of undici open.
			await response.body?.cancel();
			// 429 is the daily quota of the GCP project: the person can try again
			// tomorrow, so the app shows the limit text and not an outage.
			return fail("http", status === 429 ? "limit" : "unavailable");
		}

		// The timer still runs here: Google can send the headers and then stall
		// the body.
		const parsed = responseSchema.safeParse(await response.json());
		if (!parsed.success) return fail("shape");

		const [first] = parsed.data.routes;
		if (!first) {
			logger.info(
				{ routes: { mode, status, ms: Date.now() - startedAt } },
				"Routes API found no route",
			);
			return { ok: false, failure: "no_route" };
		}

		logger.info(
			{ routes: { mode, status, ms: Date.now() - startedAt } },
			"Routes API call answered",
		);
		return {
			ok: true,
			route: {
				mode,
				durationSeconds: first.duration,
				distanceMeters: first.distanceMeters,
				polyline: first.polyline.encodedPolyline,
				steps:
					mode === "transit"
						? transitSteps(first.legs.flatMap((leg) => leg.steps))
						: [],
			},
		};
	} catch (error) {
		return fail(
			error instanceof Error && error.name === "AbortError"
				? "timeout"
				: "network",
		);
	} finally {
		clearTimeout(timer);
	}
}
