import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({ logged: [] as string[] }));

vi.mock("api/lib/logger.js", async () => {
	const { default: pino } = await import("pino");
	return {
		logger: pino(
			{ level: "trace" },
			{ write: (line: string) => hoisted.logged.push(line) },
		),
	};
});

import {
	computeRoute,
	fieldMask,
	MAX_LEGS,
	MAX_ROUTES,
	MAX_STEPS,
	ROUTES_TIMEOUT_MS,
} from "api/services/routes/compute-route.js";

const ORIGIN = { latitude: -26.918437, longitude: -49.065931 };
const DESTINATION = { latitude: -26.903115, longitude: -49.078442 };
const fetchMock = vi.fn();

function answer(body: unknown, status = 200) {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

const SIMPLE = {
	routes: [
		{
			duration: "754s",
			distanceMeters: 950,
			polyline: { encodedPolyline: "_p~iF~ps|U_ulLnnqC" },
		},
	],
};

beforeEach(() => {
	fetchMock.mockReset();
	hoisted.logged.length = 0;
	vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe("fieldMask", () => {
	it("asks for the steps only on a transit route", () => {
		expect(fieldMask("walk")).toBe(
			"routes.duration,routes.distanceMeters,routes.polyline.encodedPolyline",
		);
		expect(fieldMask("drive")).toBe(fieldMask("walk"));
		expect(fieldMask("transit")).toContain(
			"routes.legs.steps.transitDetails.headsign",
		);
		expect(fieldMask("transit")).not.toContain(
			"routes.legs.steps.polyline",
		);
	});
});

describe("computeRoute", () => {
	it.each([
		["walk", "WALK"],
		["drive", "DRIVE"],
		["transit", "TRANSIT"],
	] as const)(
		"sends a %s request with no traffic option, the key and the mask",
		async (mode, travelMode) => {
			fetchMock.mockResolvedValue(answer(SIMPLE));

			await computeRoute("the-key", ORIGIN, DESTINATION, mode, "pt-BR");

			const [url, init] = fetchMock.mock.calls[0];
			expect(url).toBe(
				"https://routes.googleapis.com/directions/v2:computeRoutes",
			);
			expect(init.headers).toEqual({
				"Content-Type": "application/json",
				"X-Goog-Api-Key": "the-key",
				"X-Goog-FieldMask": fieldMask(mode),
			});
			// A routingPreference such as TRAFFIC_AWARE bills the call as Pro.
			expect(JSON.parse(init.body)).toEqual({
				origin: { location: { latLng: ORIGIN } },
				destination: { location: { latLng: DESTINATION } },
				travelMode,
				languageCode: "pt-BR",
				regionCode: "BR",
				units: "METRIC",
			});
			expect(init.signal).toBeInstanceOf(AbortSignal);
		},
	);

	it("returns the duration in seconds, the distance and the polyline", async () => {
		fetchMock.mockResolvedValue(answer(SIMPLE));

		const result = await computeRoute(
			"k",
			ORIGIN,
			DESTINATION,
			"walk",
			"en",
		);

		expect(result).toEqual({
			ok: true,
			route: {
				mode: "walk",
				durationSeconds: 754,
				distanceMeters: 950,
				polyline: "_p~iF~ps|U_ulLnnqC",
				steps: [],
			},
		});
	});

	it("joins the walk steps and keeps the details of each ride", async () => {
		const walk = (seconds: number, meters: number) => ({
			travelMode: "WALK",
			staticDuration: `${seconds}s`,
			distanceMeters: meters,
		});
		fetchMock.mockResolvedValue(
			answer({
				routes: [
					{
						...SIMPLE.routes[0],
						legs: [
							{
								steps: [
									walk(60, 80),
									walk(120, 150),
									{
										travelMode: "TRANSIT",
										staticDuration: "600s",
										distanceMeters: 4000,
										transitDetails: {
											headsign: " Terminal Fonte ",
											stopCount: 7,
											transitLine: {
												name: "Fortaleza - Centro",
												nameShort: "10",
												vehicle: { type: "BUS" },
											},
											stopDetails: {
												departureStop: {
													name: "Rua XV",
												},
												arrivalStop: {
													name: "Terminal Fonte",
												},
											},
											localizedValues: {
												departureTime: {
													time: { text: "14:05" },
												},
											},
										},
									},
									walk(90, 100),
								],
							},
						],
					},
				],
			}),
		);

		const result = await computeRoute(
			"k",
			ORIGIN,
			DESTINATION,
			"transit",
			"pt-BR",
		);

		expect(result.ok && result.route.steps).toEqual([
			{ kind: "walk", durationSeconds: 180, distanceMeters: 230 },
			{
				kind: "transit",
				vehicle: "BUS",
				line: "10",
				headsign: "Terminal Fonte",
				departureStop: "Rua XV",
				arrivalStop: "Terminal Fonte",
				departureTime: "14:05",
				stopCount: 7,
				durationSeconds: 600,
			},
			{ kind: "walk", durationSeconds: 90, distanceMeters: 100 },
		]);
	});

	it("uses the full line name when the line has no short name", async () => {
		fetchMock.mockResolvedValue(
			answer({
				routes: [
					{
						...SIMPLE.routes[0],
						legs: [
							{
								steps: [
									{
										travelMode: "TRANSIT",
										staticDuration: "300s",
										transitDetails: {
											transitLine: { name: "Circular" },
										},
									},
								],
							},
						],
					},
				],
			}),
		);

		const result = await computeRoute(
			"k",
			ORIGIN,
			DESTINATION,
			"transit",
			"en",
		);

		expect(result.ok && result.route.steps[0]).toMatchObject({
			kind: "transit",
			line: "Circular",
		});
	});

	it("answers no_route when Google finds no route", async () => {
		fetchMock.mockResolvedValue(answer({}));

		expect(
			await computeRoute("k", ORIGIN, DESTINATION, "transit", "en"),
		).toEqual({ ok: false, failure: "no_route" });
	});

	it("answers limit when the daily quota of the project is full", async () => {
		fetchMock.mockResolvedValue(answer({ error: { code: 429 } }, 429));

		expect(
			await computeRoute("k", ORIGIN, DESTINATION, "walk", "en"),
		).toEqual({
			ok: false,
			failure: "limit",
		});
	});

	it.each([400, 403, 500])(
		"answers unavailable on HTTP %i",
		async (status) => {
			fetchMock.mockResolvedValue(
				answer({ error: { code: status } }, status),
			);

			expect(
				await computeRoute("k", ORIGIN, DESTINATION, "walk", "en"),
			).toEqual({
				ok: false,
				failure: "unavailable",
			});
		},
	);

	it.each([
		["a route with no polyline", { routes: [{ duration: "1s" }] }],
		[
			"a duration that is not seconds",
			{ routes: [{ ...SIMPLE.routes[0], duration: "12m" }] },
		],
		["a body that is not an object", "text"],
	])("answers unavailable for %s", async (_name, body) => {
		fetchMock.mockResolvedValue(answer(body));

		expect(
			await computeRoute("k", ORIGIN, DESTINATION, "walk", "en"),
		).toEqual({
			ok: false,
			failure: "unavailable",
		});
	});

	const step = {
		travelMode: "WALK",
		staticDuration: "1s",
		distanceMeters: 1,
	};
	const withLegs = (legs: unknown[]) => ({
		routes: [{ ...SIMPLE.routes[0], legs }],
	});

	it.each([
		[
			`${MAX_ROUTES + 1} routes`,
			{ routes: Array(MAX_ROUTES + 1).fill(SIMPLE.routes[0]) },
		],
		[
			`${MAX_LEGS + 1} legs`,
			withLegs(Array(MAX_LEGS + 1).fill({ steps: [] })),
		],
		[
			`${MAX_STEPS + 1} steps in a leg`,
			withLegs([{ steps: Array(MAX_STEPS + 1).fill(step) }]),
		],
	])("answers unavailable for an answer with %s", async (_name, body) => {
		fetchMock.mockResolvedValue(answer(body));

		expect(
			await computeRoute("k", ORIGIN, DESTINATION, "transit", "en"),
		).toEqual({ ok: false, failure: "unavailable" });
	});

	it(`accepts ${MAX_ROUTES} routes, ${MAX_LEGS} legs and ${MAX_STEPS} steps`, async () => {
		const route = {
			...SIMPLE.routes[0],
			legs: [
				{ steps: Array(MAX_STEPS).fill(step) },
				...Array(MAX_LEGS - 1).fill({ steps: [] }),
			],
		};
		fetchMock.mockResolvedValue(
			answer({ routes: Array(MAX_ROUTES).fill(route) }),
		);

		const result = await computeRoute(
			"k",
			ORIGIN,
			DESTINATION,
			"transit",
			"en",
		);

		expect(result.ok).toBe(true);
	});

	it("answers unavailable on a network error", async () => {
		fetchMock.mockRejectedValue(new TypeError("fetch failed"));

		expect(
			await computeRoute("k", ORIGIN, DESTINATION, "walk", "en"),
		).toEqual({
			ok: false,
			failure: "unavailable",
		});
	});

	it(`stops waiting after ${ROUTES_TIMEOUT_MS} ms`, async () => {
		vi.useFakeTimers();
		fetchMock.mockImplementation(
			(_url: string, init: RequestInit) =>
				new Promise((_resolve, reject) => {
					init.signal?.addEventListener("abort", () =>
						reject(new DOMException("aborted", "AbortError")),
					);
				}),
		);

		const pending = computeRoute("k", ORIGIN, DESTINATION, "walk", "en");
		await vi.advanceTimersByTimeAsync(ROUTES_TIMEOUT_MS - 1);
		expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(false);
		await vi.advanceTimersByTimeAsync(1);

		expect(await pending).toEqual({ ok: false, failure: "unavailable" });
		expect(hoisted.logged.join("\n")).toContain('"failure":"timeout"');
	});

	it("logs no coordinate, key or route", async () => {
		fetchMock.mockResolvedValueOnce(answer(SIMPLE));
		await computeRoute("secret-key", ORIGIN, DESTINATION, "walk", "en");
		fetchMock.mockResolvedValueOnce(answer({ error: "-26.918437" }, 500));
		await computeRoute("secret-key", ORIGIN, DESTINATION, "walk", "en");

		const log = hoisted.logged.join("\n");
		expect(hoisted.logged).toHaveLength(2);
		for (const secret of ["-26.9", "-49.0", "secret-key", "_p~iF"]) {
			expect(log).not.toContain(secret);
		}
	});
});
