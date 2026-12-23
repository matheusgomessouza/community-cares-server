import express, { Request, Response } from "express";
import { asyncHandler } from "api/lib/async-handler.js";
import { noStore } from "api/lib/no-store.js";
import { createRateLimiter, skipInTests } from "api/lib/rate-limit.js";
import { UsersController } from "../controllers/users-controller.js";

const router = express.Router();
router.use(noStore);
const usersController = new UsersController();

// Each sign-in calls the provider and stores a session for 30 days.
const signInLimiter = createRateLimiter({
	windowMs: 60 * 1000,
	limit: 20,
	skip: skipInTests,
});

/**
 * @swagger
 * /users/authenticate/github:
 *   post:
 *     summary: Exchange OAuth code for tokens (GitHub)
 *     tags: [Auth]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/OAuthCodeInput'
 *     responses:
 *       200:
 *         description: OAuth exchange successful
 *       400:
 *         description: Code missing, or no 18+ confirmation (code adult_confirmation_required)
 *       500:
 *         description: Failed to exchange code
 */
router.post(
	"/authenticate/github",
	signInLimiter,
	asyncHandler(async (req: Request, res: Response) => {
		await usersController.authenticateWithGitHub(req, res);
	}),
);

/**
 * @swagger
 * /users/authenticate/google:
 *   post:
 *     summary: Exchange OAuth code for tokens (Google)
 *     tags: [Auth]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/OAuthCodeInput'
 *     responses:
 *       200:
 *         description: OAuth exchange successful
 *       400:
 *         description: Code missing, or no 18+ confirmation (code adult_confirmation_required)
 *       500:
 *         description: Failed to exchange code
 */
router.post(
	"/authenticate/google",
	signInLimiter,
	asyncHandler(async (req: Request, res: Response) => {
		await usersController.authenticateWithGoogle(req, res);
	}),
);

export default router;
