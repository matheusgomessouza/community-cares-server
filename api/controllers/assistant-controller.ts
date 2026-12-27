import { NextFunction, Request, Response } from "express";
import type { User } from "@prisma/client";
import { envs } from "env.js";
import {
	ASSISTANT_LOCALES,
	buildAssistantMessages,
	type AssistantLocale,
} from "api/lib/assistant-prompt.js";
import { dbErrorSummary } from "api/lib/db-error.js";
import { logger } from "api/lib/logger.js";
import { noAccount } from "api/lib/user-auth.js";
import { AccountGoneError } from "api/repositories/achievements-repository.js";
import { AssistantUsageRepository } from "api/repositories/assistant-usage-repository.js";
import { LocationsRepository } from "api/repositories/locations-repository.js";
import { activeProviders, askModel } from "api/services/assistant/ask-model.js";

const MAX_QUESTION_LENGTH = 500;

export const LIMIT_BODY = { reason: "limit" };
const UNAVAILABLE_BODY = { reason: "unavailable" };

export class AssistantController {
	requireSwitch(_req: Request, res: Response, next: NextFunction) {
		if (
			process.env.ASSISTANT_ENABLED !== "true" ||
			activeProviders().length === 0
		) {
			return res.status(503).json(UNAVAILABLE_BODY);
		}
		next();
	}

	validateBody(req: Request, res: Response, next: NextFunction) {
		const { question, locale } = (req.body ?? {}) as {
			question?: unknown;
			locale?: unknown;
		};
		const trimmed = typeof question === "string" ? question.trim() : "";
		if (trimmed.length < 1 || trimmed.length > MAX_QUESTION_LENGTH) {
			return res.status(400).json({
				message: `Error: question must have 1 to ${MAX_QUESTION_LENGTH} characters.`,
			});
		}
		if (!ASSISTANT_LOCALES.includes(locale as AssistantLocale)) {
			return res.status(400).json({
				message: "Error: locale must be en or pt-BR.",
			});
		}
		res.locals.question = trimmed;
		res.locals.locale = locale;
		next();
	}

	async claim(_req: Request, res: Response, next: NextFunction) {
		let day: Date | null;
		try {
			day = await new AssistantUsageRepository().claim(
				(res.locals.user as User).id,
				res.locals.subject as string,
				envs.ASSISTANT_APP_DAILY_LIMIT,
			);
		} catch (error) {
			if (error instanceof AccountGoneError) {
				const gone = noAccount();
				return res.status(gone.status).json(gone.body);
			}
			logger.error(
				{ db: dbErrorSummary(error) },
				"Assistant usage claim failed",
			);
			return res.status(503).json(UNAVAILABLE_BODY);
		}
		if (!day) return res.status(429).json(LIMIT_BODY);
		res.locals.day = day;
		next();
	}

	async refuseMinute(res: Response) {
		await this.refund(res);
		return res.status(429).json(LIMIT_BODY);
	}

	private async refund(res: Response) {
		try {
			await new AssistantUsageRepository().refund(
				(res.locals.user as User).id,
				res.locals.subject as string,
				res.locals.day as Date,
			);
		} catch (error) {
			logger.error(
				{ db: dbErrorSummary(error) },
				"Assistant usage refund failed",
			);
		}
	}

	async answer(_req: Request, res: Response) {
		let text: string | null = null;
		try {
			const places = await new LocationsRepository().listForAssistant();
			text = await askModel(
				buildAssistantMessages(
					res.locals.question as string,
					res.locals.locale as AssistantLocale,
					places,
				),
			);
		} catch (error) {
			logger.error(
				{ db: dbErrorSummary(error) },
				"Assistant places read failed",
			);
		}
		if (text) return res.status(200).json({ text });

		await this.refund(res);
		return res.status(503).json(UNAVAILABLE_BODY);
	}
}
