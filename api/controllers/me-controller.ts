import { NextFunction, Request, Response } from "express";
import type { User } from "@prisma/client";
import { logger } from "api/lib/logger.js";
import { isoDate } from "api/lib/brt-date.js";
import { noAccount, verifyUserRequest } from "api/lib/user-auth.js";
import { positiveId } from "api/lib/positive-id.js";
import {
	ACHIEVEMENTS,
	CATALOG_VERSION,
	EVENT_TYPES,
	publicPoints,
	type EventType,
} from "api/lib/achievements-catalog.js";
import {
	AccountGoneError,
	AchievementsRepository,
	UnknownPlaceError,
	type AppEvent,
} from "api/repositories/achievements-repository.js";
import { dbErrorSummary } from "api/lib/db-error.js";
import { UsersRepository } from "api/repositories/users-repository.js";
import { RefreshTokensRepository } from "api/repositories/refresh-tokens-repository.js";
import { RankingRepository } from "api/repositories/ranking-repository.js";
import { AssistantUsageRepository } from "api/repositories/assistant-usage-repository.js";

export class MeController {
	// ADR-002: this answer is the access and portability copy of everything
	// that the server keeps about the user. A new table for the user adds
	// its rows here.
	async get(req: Request, res: Response) {
		const check = await verifyUserRequest(req.headers.authorization);
		if (!check.ok) return res.status(check.status).json(check.body);

		const { user } = check;
		let sessions;
		let achievements;
		let consents;
		let assistantUsage;
		try {
			[sessions, achievements, consents, assistantUsage] =
				await Promise.all([
					new RefreshTokensRepository().listForSubject(check.subject),
					new AchievementsRepository().exportForUser(
						user.id,
						check.subject,
					),
					new RankingRepository().consentsForUser(user.id),
					new AssistantUsageRepository().listForUser(user.id),
				]);
		} catch (error) {
			logger.error({ db: dbErrorSummary(error) }, "GET /me failed");
			return res.status(500).json({
				message: "Error: Could not read the account, please try again.",
			});
		}

		return res.status(200).json({
			// tokenHash is the stored value: a SHA-256 of the refresh token,
			// which no route accepts in place of the token.
			sessions: sessions.map((session) => ({
				tokenHash: session.tokenHash,
				expiresAt: session.expiresAt.toISOString(),
			})),
			account: {
				provider: user.provider,
				providerUserId: user.providerUserId,
				adultConfirmedOn: isoDate(user.adultConfirmedOn),
				adultTextVersion: user.adultTextVersion,
				rankingEligibleOn: user.rankingEligibleOn
					? isoDate(user.rankingEligibleOn)
					: null,
				approvedSuggestions: user.approvedSuggestions,
				filterUseOn: user.filterUseOn
					? isoDate(user.filterUseOn)
					: null,
				filterUseCount: user.filterUseCount,
				nickname: user.nickname,
				nicknameKey: user.nicknameKey,
				nicknameSetOn: user.nicknameSetOn
					? isoDate(user.nicknameSetOn)
					: null,
				rankingOptIn: user.rankingOptIn,
			},
			rankingConsents: consents.map((consent) => ({
				optIn: consent.optIn,
				textVersion: consent.textVersion,
				at: consent.at.toISOString(),
			})),
			achievements: achievements.unlocks.map((unlock) => ({
				id: unlock.achievement,
				catalogVersion: unlock.catalogVersion,
				unlockedOn: isoDate(unlock.unlockedOn),
			})),
			usageDays: achievements.usageDays.map((row) => isoDate(row.day)),
			openedPlaces: achievements.openedPlaces.map((row) => ({
				locationId: row.locationId,
				openedOn: isoDate(row.openedOn),
			})),
			assistantUsage: assistantUsage.map((row) => ({
				day: isoDate(row.day),
				count: row.count,
			})),
			// The suggestions that this account sent and that wait for an
			// admin. The LGPD right of access (art. 18, II and art. 19) covers
			// their content, not only their count.
			pendingSuggestions: achievements.pendingSuggestions.map(
				(suggestion) => ({
					id: suggestion.id,
					name: suggestion.name,
					type: suggestion.type,
					address: suggestion.address,
					contact: suggestion.contact,
					coords: suggestion.coords,
					imageUrl: suggestion.image_url,
					createdAt: suggestion.createdAt
						? suggestion.createdAt.toISOString()
						: null,
				}),
			),
		});
	}

	// The events route needs the account before its limiter, which counts
	// per user and not per address.
	async requireUser(req: Request, res: Response, next: NextFunction) {
		const check = await verifyUserRequest(req.headers.authorization);
		if (!check.ok) return res.status(check.status).json(check.body);
		res.locals.user = check.user;
		res.locals.subject = check.subject;
		next();
	}

	async achievements(req: Request, res: Response) {
		const check = await verifyUserRequest(req.headers.authorization);
		if (!check.ok) return res.status(check.status).json(check.body);

		let data;
		try {
			data = await new AchievementsRepository().listForUser(
				check.user.id,
			);
		} catch (error) {
			logger.error(
				{ db: dbErrorSummary(error) },
				"GET /me/achievements failed",
			);
			return res.status(500).json({
				message:
					"Error: Could not read the achievements, please try again.",
			});
		}

		const unlockedOn = new Map(
			data.unlocks.map((unlock) => [
				unlock.achievement,
				unlock.unlockedOn,
			]),
		);
		return res.status(200).json({
			catalogVersion: CATALOG_VERSION,
			points: publicPoints(unlockedOn.keys()),
			achievements: ACHIEVEMENTS.map((achievement) => {
				const date = unlockedOn.get(achievement.id);
				return {
					id: achievement.id,
					points: achievement.points,
					public: achievement.public,
					unlockedOn: date ? isoDate(date) : null,
				};
			}),
			progress: {
				usageDays: data.usageDays,
				approvedSuggestions: check.user.approvedSuggestions,
			},
		});
	}

	async recordEvent(req: Request, res: Response) {
		const user = res.locals.user as User;
		const subject = res.locals.subject as string;
		const { type, placeId } = (req.body ?? {}) as {
			type?: unknown;
			placeId?: unknown;
		};

		if (!EVENT_TYPES.includes(type as EventType)) {
			return res.status(400).json({
				message:
					"Error: type must be app_opened, filter_used or place_opened.",
			});
		}
		let event: AppEvent;
		if (type === "place_opened") {
			const id = positiveId(placeId);
			if (id === undefined) {
				return res.status(400).json({
					message: "Error: placeId must be a positive integer.",
				});
			}
			event = { type, placeId: id };
		} else {
			if (placeId !== undefined) {
				return res.status(400).json({
					message: "Error: placeId is only for place_opened.",
				});
			}
			event = { type: type as Exclude<EventType, "place_opened"> };
		}

		try {
			const result = await new AchievementsRepository().recordEvent(
				user.id,
				subject,
				event,
			);
			return res.status(200).json({
				counted: result.counted,
				unlocked: result.unlocked.map((achievement) => ({
					id: achievement.id,
					points: achievement.points,
					public: achievement.public,
				})),
			});
		} catch (error) {
			if (error instanceof AccountGoneError) {
				const gone = noAccount();
				return res.status(gone.status).json(gone.body);
			}
			if (error instanceof UnknownPlaceError) {
				return res.status(400).json({
					message: "Error: placeId does not match a location.",
				});
			}
			// The log has the error summary only: no place id and no
			// achievement, because the aid achievements are private.
			logger.error(
				{ db: dbErrorSummary(error) },
				"POST /me/events failed",
			);
			return res.status(500).json({
				message: "Error: Could not save the event, please try again.",
			});
		}
	}

	async delete(req: Request, res: Response) {
		const check = await verifyUserRequest(req.headers.authorization);
		if (!check.ok) return res.status(check.status).json(check.body);

		try {
			await new UsersRepository().deleteAccount(
				check.user.id,
				check.subject,
			);
		} catch (error) {
			logger.error({ db: dbErrorSummary(error) }, "DELETE /me failed");
			return res.status(500).json({
				message:
					"Error: Could not delete the account, please try again.",
			});
		}

		return res.status(204).send();
	}
}
