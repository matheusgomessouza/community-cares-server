import request from "supertest";
import type { Express } from "express";
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";

const hoisted = vi.hoisted(() => {
	process.env.AUTH_SECRET_KEY = "test-secret";
	return {
		userFindUnique: vi.fn(),
		locationsFindUnique: vi.fn(),
		logged: [] as string[],
	};
});

vi.mock("env.js", () => ({
	envs: {
		FRONTEND_ORIGIN: "http://localhost:3000",
		ADMIN_FRONTEND_URL: "http://localhost:3001",
		AWS_REGION: "sa-east-1",
		AWS_ACCESS_KEY_ID: "test-key-id",
		AWS_SECRET_ACCESS_KEY: "test-secret",
		S3_BUCKET: "test-bucket",
		S3_PUBLIC_BASE_URL: "https://test-bucket.s3.sa-east-1.amazonaws.com",
		ASSISTANT_APP_DAILY_LIMIT: 45,
	},
}));

vi.mock("@prisma/client", () => ({
	PrismaClient: class {
		user = { findUnique: hoisted.userFindUnique };
		locations = { findUnique: hoisted.locationsFindUnique };
	},
}));

// The real logger is silent in tests. This one writes to a list, so a test
// can search every line, the request log of pino-http included.
vi.mock("api/lib/logger.js", async (importOriginal) => {
	const { loggerOptions } =
		await importOriginal<typeof import("api/lib/logger.js")>();
	const { default: pino } = await import("pino");
	return {
		loggerOptions,
		logger: pino(
			{ ...loggerOptions, level: "trace" },
			{ write: (line: string) => hoisted.logged.push(line) },
		),
	};
});

import { createAccessToken } from "api/services/auth-tokens.js";

const ORIGIN = { latitude: -26.918437, longitude: -49.065931 };
const PLACE_COORDS = { latitude: -26.903115, longitude: -49.078442 };
const BODY = { origin: ORIGIN, locationId: 7, mode: "walk", locale: "pt-BR" };
const GOOGLE_ROUTE = {
	routes: [
		{
			duration: "754s",
			distanceMeters: 950,
			polyline: { encodedPolyline: "_p~iF~ps|U_ulLnnqC" },
		},
	],
};

let app: Express;
let token: string;
let userId: string;
const fetchMock = vi.fn();

beforeAll(async () => {
	app = (await import("./index.js")).app;
	token = `Bearer ${await createAccessToken({ sub: "github:12345" })}`;
});

beforeEach(() => {
	vi.clearAllMocks();
	fetchMock.mockReset();
	hoisted.logged.length = 0;
	userId = "user-secret-id";
	hoisted.userFindUnique.mockImplementation(async () => ({ id: userId }));
	hoisted.locationsFindUnique.mockResolvedValue({ coords: PLACE_COORDS });
	fetchMock.mockImplementation(async () => Response.json(GOOGLE_ROUTE));
	vi.stubGlobal("fetch", fetchMock);
	vi.stubEnv("ROUTES_ENABLED", "true");
	vi.stubEnv("GOOGLE_ROUTES_API_KEY", "routes-key");
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
});

function route(
	body: object = BODY,
	ip = "203.0.113.1",
	authorization: string | null = token,
) {
	const call = request(app).post("/routes").set("X-Forwarded-For", ip);
	if (authorization) call.set("Authorization", authorization);
	return call.send(body);
}

describe("POST /routes", () => {
	it.each([
		["the switch is unset", "ROUTES_ENABLED", undefined],
		["the switch is TRUE", "ROUTES_ENABLED", "TRUE"],
		["the key is empty", "GOOGLE_ROUTES_API_KEY", ""],
	])("answers 503 when %s", async (_name, variable, value) => {
		if (value === undefined) vi.stubEnv(variable, undefined);
		else vi.stubEnv(variable, value);

		const res = await route();

		expect(res.status).toBe(503);
		expect(res.body).toEqual({ reason: "unavailable" });
		expect(hoisted.userFindUnique).not.toHaveBeenCalled();
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("answers 401 without a session and 403 without an account", async () => {
		expect((await route(BODY, undefined, null)).status).toBe(401);
		hoisted.userFindUnique.mockResolvedValue(null);
		const res = await route();

		expect(res.status).toBe(403);
		expect(res.body.code).toBe("adult_confirmation_required");
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it.each([
		["no origin", { ...BODY, origin: undefined }],
		[
			"a latitude out of range",
			{ ...BODY, origin: { latitude: 91, longitude: 0 } },
		],
		[
			"a longitude as text",
			{ ...BODY, origin: { latitude: 0, longitude: "-49" } },
		],
		[
			"a free destination point",
			{ ...BODY, locationId: undefined, destination: PLACE_COORDS },
		],
		["a locationId as text", { ...BODY, locationId: "7" }],
		["a locationId of 0", { ...BODY, locationId: 0 }],
		["a locationId above int4", { ...BODY, locationId: 2_147_483_648 }],
		["a bicycle mode", { ...BODY, mode: "bicycle" }],
		["an unknown locale", { ...BODY, locale: "es" }],
	])("answers 400 for %s", async (_name, body) => {
		const res = await route(body);

		expect(res.status).toBe(400);
		expect(hoisted.locationsFindUnique).not.toHaveBeenCalled();
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("sends the place coordinates from the database and returns the route", async () => {
		const res = await route();

		expect(res.status).toBe(200);
		expect(res.headers["cache-control"]).toBe("no-store");
		expect(res.body).toEqual({
			mode: "walk",
			durationSeconds: 754,
			distanceMeters: 950,
			polyline: "_p~iF~ps|U_ulLnnqC",
			steps: [],
		});
		expect(hoisted.locationsFindUnique).toHaveBeenCalledWith({
			where: { id: 7 },
			select: { coords: true },
		});
		const sent = JSON.parse(fetchMock.mock.calls[0][1].body);
		expect(sent.origin.location.latLng).toEqual(ORIGIN);
		expect(sent.destination.location.latLng).toEqual(PLACE_COORDS);
		expect(fetchMock.mock.calls[0][1].headers["X-Goog-Api-Key"]).toBe(
			"routes-key",
		);
	});

	it("reads the coordinates that production stores as text", async () => {
		hoisted.locationsFindUnique.mockResolvedValue({
			coords: {
				latitude: " -26.800969255521974",
				longitude: "-49.110235759955806",
			},
		});

		const res = await route();

		expect(res.status).toBe(200);
		const sent = JSON.parse(fetchMock.mock.calls[0][1].body);
		expect(sent.destination.location.latLng).toEqual({
			latitude: -26.800969255521974,
			longitude: -49.110235759955806,
		});
	});

	it.each([
		["does not exist", null],
		["has no longitude", { coords: { latitude: -26.9 } }],
		["has an empty text", { coords: { latitude: "", longitude: "-49" } }],
		[
			"has a blank text",
			{ coords: { latitude: "-26.9", longitude: "  " } },
		],
		[
			"has a partial number",
			{ coords: { latitude: "-26.9abc", longitude: "-49" } },
		],
		[
			"has a text that is not a number",
			{ coords: { latitude: "abc", longitude: "-49" } },
		],
		[
			"has a latitude out of range",
			{ coords: { latitude: "-95", longitude: "-49" } },
		],
		[
			"has a longitude out of range",
			{ coords: { latitude: -26.9, longitude: 181 } },
		],
		["has a boolean", { coords: { latitude: true, longitude: "-49" } }],
		[
			"has an infinite text",
			{ coords: { latitude: "Infinity", longitude: "-49" } },
		],
		[
			"has a negative infinite text",
			{ coords: { latitude: "-26.9", longitude: "-Infinity" } },
		],
		[
			"has a text that overflows to infinity",
			{ coords: { latitude: "1e309", longitude: "-49" } },
		],
		[
			"has a text that is not a number (NaN)",
			{ coords: { latitude: "NaN", longitude: "-49" } },
		],
	])("answers 404 no_location when the place %s", async (_name, row) => {
		hoisted.locationsFindUnique.mockResolvedValue(row);

		const res = await route();

		expect(res.status).toBe(404);
		expect(res.body).toEqual({ reason: "no_location" });
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("answers 503 when the database read fails", async () => {
		hoisted.locationsFindUnique.mockRejectedValue(new Error("db down"));

		const res = await route();

		expect(res.status).toBe(503);
		expect(res.body).toEqual({ reason: "unavailable" });
	});

	it.each([
		[
			"Google finds no route",
			() => Response.json({}),
			404,
			{ reason: "no_route" },
		],
		[
			"the daily quota is full",
			() => new Response("{}", { status: 429 }),
			429,
			{ reason: "limit" },
		],
		[
			"Google fails",
			() => new Response("{}", { status: 500 }),
			503,
			{ reason: "unavailable" },
		],
	])("maps the answer when %s", async (_name, reply, status, body) => {
		fetchMock.mockImplementation(async () => reply());

		const res = await route();

		expect(res.status).toBe(status);
		expect(res.body).toEqual(body);
	});

	it("limits 1 user to 30 routes an hour, on any address", async () => {
		// The limiters skip requests in the test env.
		vi.stubEnv("NODE_ENV", "development");

		for (let n = 0; n < 30; n++) {
			expect((await route(BODY, `198.51.100.${n}`)).status).toBe(200);
		}
		const blocked = await route(BODY, "198.51.100.200");
		expect(blocked.status).toBe(429);
		expect(blocked.body).toEqual({ reason: "limit" });

		userId = "other-user";
		expect((await route(BODY, "198.51.100.201")).status).toBe(200);
		expect(fetchMock).toHaveBeenCalledTimes(31);
	});

	it("does not count an invalid body against the user", async () => {
		vi.stubEnv("NODE_ENV", "development");
		userId = "careful-user";

		for (let n = 0; n < 30; n++) {
			expect(
				(await route({ ...BODY, mode: "x" }, `192.0.2.${n}`)).status,
			).toBe(400);
		}
		expect((await route(BODY, "192.0.2.100")).status).toBe(200);
	});

	it("limits 1 address to 30 requests a minute", async () => {
		vi.stubEnv("NODE_ENV", "development");

		for (let n = 0; n < 30; n++) {
			userId = `address-user-${n}`;
			expect((await route(BODY, "203.0.113.77")).status).toBe(200);
		}
		userId = "address-user-last";
		const blocked = await route(BODY, "203.0.113.77");
		expect(blocked.status).toBe(429);
		expect(blocked.body).toEqual({ reason: "limit" });
		expect(hoisted.userFindUnique).toHaveBeenCalledTimes(30);
	});

	it("keeps the coordinates, the key and the user out of the log", async () => {
		await route();
		fetchMock.mockImplementation(
			async () => new Response("{}", { status: 500 }),
		);
		await route();

		const log = hoisted.logged.join("\n");
		expect(log).toContain("Routes API call answered");
		for (const secret of [
			"-26.918",
			"-49.065",
			"-26.903",
			"-49.078",
			"routes-key",
			"_p~iF",
			"user-secret-id",
			"github:12345",
		]) {
			expect(log).not.toContain(secret);
		}
	});
});
