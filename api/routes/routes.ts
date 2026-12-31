import express, { Request, Response } from "express";
import type { User } from "@prisma/client";
import { asyncHandler } from "api/lib/async-handler.js";
import { noStore } from "api/lib/no-store.js";
import { createRateLimiter, skipInTests } from "api/lib/rate-limit.js";
import { MeController } from "../controllers/me-controller.js";
import {
	LIMIT_BODY,
	RoutesController,
} from "../controllers/routes-controller.js";

export const ROUTES_ADDRESS_MINUTE_LIMIT = 30;
export const ROUTES_USER_HOUR_LIMIT = 30;

const router = express.Router();
// The answer is a route from the position of a person.
router.use(noStore);
const routesController = new RoutesController();
const meController = new MeController();

const addressLimiter = createRateLimiter({
	windowMs: 60 * 1000,
	limit: ROUTES_ADDRESS_MINUTE_LIMIT,
	skip: skipInTests,
	message: LIMIT_BODY,
});

// The count lives in memory, so a restart clears it. The GCP daily quota of
// the Routes API stays the hard limit on the cost.
const userLimiter = createRateLimiter({
	windowMs: 60 * 60 * 1000,
	limit: ROUTES_USER_HOUR_LIMIT,
	skip: skipInTests,
	keyGenerator: (_req: Request, res: Response) =>
		(res.locals.user as User).id,
	message: LIMIT_BODY,
});

/**
 * @swagger
 * /routes:
 *   post:
 *     summary: Compute a route from the position of a person to a place
 *     description: The server asks the Google Routes API for 1 route. It keeps and logs no coordinates. A user has 30 routes per hour.
 *     tags: [Routes]
 *     security:
 *       - BearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [origin, locationId, mode, locale]
 *             properties:
 *               origin:
 *                 type: object
 *                 required: [latitude, longitude]
 *                 properties:
 *                   latitude:
 *                     type: number
 *                   longitude:
 *                     type: number
 *               locationId:
 *                 type: integer
 *                 description: The id of a published place
 *               mode:
 *                 type: string
 *                 enum: [walk, drive, transit]
 *               locale:
 *                 type: string
 *                 enum: [en, pt-BR]
 *     responses:
 *       200:
 *         description: The route with its encoded polyline, duration, distance and, for transit, its steps
 *       400:
 *         description: Invalid body
 *       401:
 *         description: No valid access token
 *       403:
 *         description: No account; sign in again and confirm 18 or older
 *       404:
 *         description: The place does not exist (reason no_location), or Google found no route (reason no_route)
 *       429:
 *         description: A limit is full; reason is limit
 *       503:
 *         description: Routes are off or Google did not answer; reason is unavailable
 */
router.post(
	"/",
	routesController.requireSwitch,
	addressLimiter,
	asyncHandler(async (req: Request, res: Response, next) => {
		await meController.requireUser(req, res, next);
	}),
	routesController.validateBody,
	userLimiter,
	asyncHandler(async (req: Request, res: Response) => {
		await routesController.answer(req, res);
	}),
);

export default router;
