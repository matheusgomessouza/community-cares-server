import express, { Request, Response } from "express";
import { asyncHandler } from "api/lib/async-handler.js";
import { noStore } from "api/lib/no-store.js";
import { createRateLimiter, skipInTests } from "api/lib/rate-limit.js";
import { RefreshTokenController } from "../controllers/refresh-token-controller.js";

const router = express.Router();
router.use(noStore);
const refreshTokenController = new RefreshTokenController();

// Each refresh rotates the session in a database transaction. The access token
// lasts 15 minutes, so 1 app needs about 4 refreshes an hour; the limit is per
// address, and a mobile carrier can put a lot of phones behind 1 address.
const refreshLimiter = createRateLimiter({
	windowMs: 60 * 1000,
	limit: 30,
	skip: skipInTests,
});

/**
 * @swagger
 * /auth/refresh:
 *   post:
 *     summary: Refresh access token
 *     tags: [Auth]
 *     responses:
 *       200:
 *         description: New access token
 *       401:
 *         description: Unauthorized
 *       429:
 *         description: More than 30 requests in 1 minute from 1 address
 */
router.post(
	"/refresh",
	refreshLimiter,
	asyncHandler(async (req: Request, res: Response) => {
		await refreshTokenController.refresh(req, res);
	}),
);

/**
 * @swagger
 * /auth/logout:
 *   post:
 *     summary: Logout user (revoke token)
 *     tags: [Auth]
 *     responses:
 *       200:
 *         description: Logged out
 */
router.post(
	"/logout",
	asyncHandler(async (req: Request, res: Response) => {
		await refreshTokenController.logout(req, res);
	}),
);

/**
 * @swagger
 * /auth/me:
 *   get:
 *     summary: Get current authenticated user
 *     tags: [Auth]
 *     responses:
 *       200:
 *         description: Authenticated user info
 *       401:
 *         description: Unauthorized
 */
router.get(
	"/me",
	asyncHandler(async (req: Request, res: Response) => {
		await refreshTokenController.me(req, res);
	}),
);

export default router;
