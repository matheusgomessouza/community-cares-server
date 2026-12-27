import express, { Request, Response } from "express";
import { asyncHandler } from "api/lib/async-handler.js";
import { noStore } from "api/lib/no-store.js";
import { createRateLimiter, skipInTests } from "api/lib/rate-limit.js";
import {
	AssistantController,
	LIMIT_BODY,
} from "../controllers/assistant-controller.js";
import { MeController } from "../controllers/me-controller.js";

export const ASSISTANT_MINUTE_LIMIT = 15;

const router = express.Router();
// The answer replies to a question that a person sent.
router.use(noStore);
const assistantController = new AssistantController();
const meController = new MeController();

const addressLimiter = createRateLimiter({
	windowMs: 60 * 1000,
	limit: 30,
	skip: skipInTests,
	message: LIMIT_BODY,
});

// OpenRouter refuses more than 20 free calls a minute for the whole app. The
// limit runs after the daily count, so a client with no session or with no
// questions left cannot block the chat for everyone.
const appLimiter = createRateLimiter({
	windowMs: 60 * 1000,
	limit: ASSISTANT_MINUTE_LIMIT,
	skip: skipInTests,
	keyGenerator: () => "assistant",
	handler: asyncHandler(async (_req: Request, res: Response) => {
		await assistantController.refuseMinute(res);
	}),
});

/**
 * @swagger
 * /assistant/messages:
 *   post:
 *     summary: Answer a question about Community Cares with a language model
 *     description: The server keeps no question text. A user has 5 questions per UTC day.
 *     tags: [Assistant]
 *     security:
 *       - BearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [question, locale]
 *             properties:
 *               question:
 *                 type: string
 *                 description: 1 to 500 characters after the trim
 *               locale:
 *                 type: string
 *                 enum: [en, pt-BR]
 *     responses:
 *       200:
 *         description: The answer in text
 *       400:
 *         description: Invalid question or locale
 *       401:
 *         description: No valid access token
 *       403:
 *         description: No account; sign in again and confirm 18 or older
 *       429:
 *         description: A limit is full; reason is limit
 *       503:
 *         description: The assistant is off or no model answered; reason is unavailable
 */
router.post(
	"/messages",
	assistantController.requireSwitch,
	addressLimiter,
	asyncHandler(async (req: Request, res: Response, next) => {
		await meController.requireUser(req, res, next);
	}),
	assistantController.validateBody,
	asyncHandler(async (req: Request, res: Response, next) => {
		await assistantController.claim(req, res, next);
	}),
	appLimiter,
	asyncHandler(async (req: Request, res: Response) => {
		await assistantController.answer(req, res);
	}),
);

export default router;
