import express, { Request, Response } from "express";
import { asyncHandler } from "api/lib/async-handler.js";
import { createRateLimiter, skipInTests } from "api/lib/rate-limit.js";
import { noStore } from "api/lib/no-store.js";
import { AdminUsersController } from "../controllers/admin-users-controller.js";

const router = express.Router();
router.use(noStore);
const adminUsersController = new AdminUsersController();

// Only failed sign-ins count, so an admin who signs in often is not blocked.
const signInLimiter = createRateLimiter({
	windowMs: 15 * 60 * 1000,
	limit: 10,
	skip: skipInTests,
	skipSuccessfulRequests: true,
});

/**
 * @swagger
 * /admin-users/authenticate:
 *   post:
 *     summary: Authenticate admin user
 *     tags: [Auth]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/AdminAuthInput'
 *     responses:
 *       200:
 *         description: Authentication successful with JWT token
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 *                 token:
 *                   type: string
 *       400:
 *         description: The username or the password is missing or is not a string
 *       401:
 *         description: The username or the password is wrong. The text is the same for both cases.
 *       429:
 *         description: The client sent 10 failed sign-ins in 15 minutes
 *       500:
 *         description: Unable to authenticate
 */
router.post(
	"/authenticate",
	signInLimiter,
	asyncHandler(async (req: Request, res: Response) => {
		await adminUsersController.authenticate(req, res);
	}),
);

/**
 * @swagger
 * /admin-users:
 *   post:
 *     summary: Create a new admin user. Only an admin can call this route.
 *     tags: [Admin]
 *     security:
 *       - BearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/AdminUserInput'
 *     responses:
 *       201:
 *         $ref: '#/components/responses/MessageResponse'
 *       400:
 *         description: The body is not valid, or the username or the e-mail is already in use
 *       401:
 *         description: Missing, expired or invalid access token
 *       403:
 *         description: The access token has no admin role
 *       500:
 *         description: Error creating admin user
 */
router.post(
	"/",
	asyncHandler(async (req: Request, res: Response) => {
		await adminUsersController.createAdminUser(req, res);
	}),
);

/**
 * @swagger
 * /admin-users/me:
 *   get:
 *     summary: Return the name and the username of the admin of the token.
 *     tags: [Admin]
 *     security:
 *       - BearerAuth: []
 *     responses:
 *       200:
 *         description: The name and the username of the admin
 *       401:
 *         description: Missing, expired or invalid access token
 *       403:
 *         description: The access token has no admin role
 */
router.get(
	"/me",
	asyncHandler(async (req: Request, res: Response) => {
		await adminUsersController.getCurrentAdmin(req, res);
	}),
);

export default router;
