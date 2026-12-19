import express, { Request, Response } from "express";
import { asyncHandler } from "api/lib/async-handler.js";
import { noStore } from "api/lib/no-store.js";
import { createRateLimiter, skipInTests } from "api/lib/rate-limit.js";
import { MeController } from "../controllers/me-controller.js";

const router = express.Router();
// The answer is the personal record of the user.
router.use(noStore);
const meController = new MeController();

const meLimiter = createRateLimiter({
	windowMs: 60 * 1000,
	limit: 30,
	skip: skipInTests,
});

/**
 * @swagger
 * /me:
 *   get:
 *     summary: Get every record that the server keeps about the mobile user
 *     tags: [Me]
 *     responses:
 *       200:
 *         description: The account record
 *       401:
 *         description: No valid access token
 *       403:
 *         description: No account; sign in again and confirm 18 or older
 *   delete:
 *     summary: Delete the account and every session of the mobile user
 *     tags: [Me]
 *     responses:
 *       204:
 *         description: Deleted
 *       401:
 *         description: No valid access token
 */
router.get(
	"/",
	meLimiter,
	asyncHandler(async (req: Request, res: Response) => {
		await meController.get(req, res);
	}),
);

router.delete(
	"/",
	meLimiter,
	asyncHandler(async (req: Request, res: Response) => {
		await meController.delete(req, res);
	}),
);

export default router;
