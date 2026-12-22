import express, { Request, Response } from "express";
import { asyncHandler } from "api/lib/async-handler.js";
import { noStore } from "api/lib/no-store.js";
import { createRateLimiter, skipInTests } from "api/lib/rate-limit.js";
import { RankingController } from "../controllers/ranking-controller.js";

const router = express.Router();
router.use(noStore);
const rankingController = new RankingController();

const resetLimiter = createRateLimiter({
	windowMs: 60 * 1000,
	limit: 20,
	skip: skipInTests,
});

/**
 * @swagger
 * /nicknames/reset:
 *   post:
 *     summary: Remove a nickname from the ranking (owner moderation)
 *     description: The nickname travels in the body, so the request log does not show it. The reset starts new 30 days before the user can choose a nickname again.
 *     tags: [Nicknames]
 *     security:
 *       - BearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [nickname]
 *             properties:
 *               nickname:
 *                 type: string
 *     responses:
 *       204:
 *         description: Removed
 *       400:
 *         description: No nickname in the body
 *       401:
 *         description: Missing, expired or invalid access token
 *       403:
 *         description: The access token has no admin role
 *       404:
 *         description: No user has this nickname
 */
router.post(
	"/reset",
	resetLimiter,
	asyncHandler(async (req: Request, res: Response) => {
		await rankingController.resetNickname(req, res);
	}),
);

export default router;
