import express, { Request, Response } from "express";
import { asyncHandler } from "api/lib/async-handler.js";
import { noStore } from "api/lib/no-store.js";
import { createRateLimiter, skipInTests } from "api/lib/rate-limit.js";
import { MeController } from "../controllers/me-controller.js";
import { RankingController } from "../controllers/ranking-controller.js";

const router = express.Router();
// The answer is the personal record of the user.
router.use(noStore);
const meController = new MeController();
const rankingController = new RankingController();

const meLimiter = createRateLimiter({
	windowMs: 60 * 1000,
	limit: 30,
	skip: skipInTests,
});

// The app sends an event per filter use and per opened place, so the events
// get their own budget. The address limit runs before the token check; the
// user limit runs after it (ADR-002 rate limits each user).
const eventsAddressLimiter = createRateLimiter({
	windowMs: 60 * 1000,
	limit: 120,
	skip: skipInTests,
});

export function userKey(_req: Request, res: Response): string {
	return `user:${(res.locals.user as { id: string }).id}`;
}

const eventsUserLimiter = createRateLimiter({
	windowMs: 60 * 1000,
	limit: 60,
	skip: skipInTests,
	keyGenerator: userKey,
});

// A taken nickname answers 409, so the limit also slows a script that
// tests which nicknames exist.
const nicknameUserLimiter = createRateLimiter({
	windowMs: 60 * 60 * 1000,
	limit: 10,
	skip: skipInTests,
	keyGenerator: userKey,
});

// A consent change adds a row, so the limit caps the rows of 1 user.
const consentUserLimiter = createRateLimiter({
	windowMs: 60 * 60 * 1000,
	limit: 20,
	skip: skipInTests,
	keyGenerator: userKey,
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

/**
 * @swagger
 * /me/achievements:
 *   get:
 *     summary: Get the achievement catalog with the unlocks of the mobile user
 *     tags: [Me]
 *     responses:
 *       200:
 *         description: The catalog, the unlock dates, the public points and the progress
 *       401:
 *         description: No valid access token
 *       403:
 *         description: No account; sign in again and confirm 18 or older
 * /me/events:
 *   post:
 *     summary: Record an app event; the server dates it and decides the unlocks
 *     tags: [Me]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [type]
 *             properties:
 *               type:
 *                 type: string
 *                 enum: [app_opened, filter_used, place_opened]
 *               placeId:
 *                 type: integer
 *                 description: Required for place_opened only
 *     responses:
 *       200:
 *         description: The new unlocks; counted is false after the daily filter cap
 *       400:
 *         description: Unknown type or place
 *       401:
 *         description: No valid access token
 *       403:
 *         description: No account; sign in again and confirm 18 or older
 *       429:
 *         description: Too many events
 */
router.get(
	"/achievements",
	meLimiter,
	asyncHandler(async (req: Request, res: Response) => {
		await meController.achievements(req, res);
	}),
);

router.post(
	"/events",
	eventsAddressLimiter,
	asyncHandler(async (req: Request, res: Response, next) => {
		await meController.requireUser(req, res, next);
	}),
	eventsUserLimiter,
	asyncHandler(async (req: Request, res: Response) => {
		await meController.recordEvent(req, res);
	}),
);

/**
 * @swagger
 * /me/ranking:
 *   get:
 *     summary: Get the ranking of the current and the previous month, with the own ranking settings
 *     description: The top 10 shows nickname and points only. A month with fewer than 5 users with points shows no entries.
 *     tags: [Me]
 *     responses:
 *       200:
 *         description: The ranking settings of the user and 2 months
 *       401:
 *         description: No valid access token
 *       403:
 *         description: No account; sign in again and confirm 18 or older
 * /me/nickname:
 *   put:
 *     summary: Set the nickname that the ranking shows
 *     tags: [Me]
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
 *                 description: 3 to 20 characters after NFKC
 *     responses:
 *       200:
 *         description: Saved
 *       400:
 *         description: nickname_invalid or nickname_not_allowed
 *       409:
 *         description: nickname_taken or nickname_change_too_soon
 *       429:
 *         description: Too many changes
 * /me/ranking/consent:
 *   put:
 *     summary: Join or leave the ranking; the server records the consent event
 *     tags: [Me]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [opt_in]
 *             properties:
 *               opt_in:
 *                 type: boolean
 *               text_version:
 *                 type: string
 *                 description: The version of the ranking text that the app showed. An opt-in needs a known version; an opt-out works without one.
 *     responses:
 *       200:
 *         description: Saved
 *       400:
 *         description: opt_in is not a boolean, or ranking_text_version_unknown for an opt-in
 *       409:
 *         description: nickname_required or ranking_account_too_new
 *       429:
 *         description: Too many changes
 */
router.get(
	"/ranking",
	meLimiter,
	asyncHandler(async (req: Request, res: Response) => {
		await rankingController.ranking(req, res);
	}),
);

router.put(
	"/nickname",
	meLimiter,
	asyncHandler(async (req: Request, res: Response, next) => {
		await meController.requireUser(req, res, next);
	}),
	nicknameUserLimiter,
	asyncHandler(async (req: Request, res: Response) => {
		await rankingController.setNickname(req, res);
	}),
);

router.put(
	"/ranking/consent",
	meLimiter,
	asyncHandler(async (req: Request, res: Response, next) => {
		await meController.requireUser(req, res, next);
	}),
	consentUserLimiter,
	asyncHandler(async (req: Request, res: Response) => {
		await rankingController.setConsent(req, res);
	}),
);

export default router;
