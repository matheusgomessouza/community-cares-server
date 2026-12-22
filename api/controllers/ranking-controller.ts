import { Request, Response } from "express";
import type { User } from "@prisma/client";
import { logger } from "api/lib/logger.js";
import { brtDate, isoDate } from "api/lib/brt-date.js";
import { dbErrorSummary } from "api/lib/db-error.js";
import { verifyAdminRequest } from "api/lib/admin-auth.js";
import { noAccount, verifyUserRequest } from "api/lib/user-auth.js";
import { RANKING_TEXT_VERSIONS } from "api/lib/legal-versions.js";
import { checkNickname, nicknameKey } from "api/lib/nickname.js";
import { RANKING_MIN_USERS, monthRange, rankMonth } from "api/lib/ranking.js";
import { AccountGoneError } from "api/repositories/achievements-repository.js";
import {
	AccountTooNewError,
	NicknameRequiredError,
	NicknameTakenError,
	NicknameTooSoonError,
	RankingRepository,
	nicknameChangeOn,
} from "api/repositories/ranking-repository.js";

function dateOrNull(date: Date | null): string | null {
	return date ? isoDate(date) : null;
}

// The logs of this controller carry no nickname (ADR-002): the nickname
// travels in the body, and the errors log the database summary only.
export class RankingController {
	async ranking(req: Request, res: Response) {
		const check = await verifyUserRequest(req.headers.authorization);
		if (!check.ok) return res.status(check.status).json(check.body);

		const { user } = check;
		const today = brtDate();
		const current = monthRange(today, 0);
		const previous = monthRange(today, -1);
		const repo = new RankingRepository();
		let rows;
		try {
			rows = await Promise.all([
				repo.rowsOfMonth(current, today),
				repo.rowsOfMonth(previous, today),
				repo.lastConsent(user.id),
			]);
		} catch (error) {
			logger.error(
				{ db: dbErrorSummary(error) },
				"GET /me/ranking failed",
			);
			return res.status(500).json({
				message: "Error: Could not read the ranking, please try again.",
			});
		}
		const [currentRows, previousRows, consent] = rows;

		return res.status(200).json({
			minimumUsers: RANKING_MIN_USERS,
			profile: {
				optIn: user.rankingOptIn,
				nickname: user.nickname,
				nicknameChangeOn: dateOrNull(
					nicknameChangeOn(user.nicknameSetOn, today),
				),
				eligibleOn: dateOrNull(user.rankingEligibleOn),
				textVersion: consent?.optIn ? consent.textVersion : null,
			},
			months: [
				rankMonth(current.month, currentRows, user.id),
				rankMonth(previous.month, previousRows, user.id),
			],
		});
	}

	async setNickname(req: Request, res: Response) {
		const user = res.locals.user as User;
		const subject = res.locals.subject as string;
		const check = checkNickname(
			(req.body as { nickname?: unknown } | undefined)?.nickname,
		);
		if (!check.ok) {
			return res.status(400).json({
				message:
					check.code === "nickname_invalid"
						? "Error: Use 3 to 20 letters a to z, with or without accents, or digits. Use at most 4 digits and 1 space, dot, hyphen or underscore between words."
						: "Error: Choose another nickname.",
				code: check.code,
			});
		}

		try {
			const saved = await new RankingRepository().setNickname(
				user.id,
				subject,
				check.nickname,
				check.key,
			);
			return res.status(200).json({
				nickname: saved.nickname,
				nicknameChangeOn: dateOrNull(
					nicknameChangeOn(saved.setOn, brtDate()),
				),
			});
		} catch (error) {
			if (error instanceof AccountGoneError) {
				const gone = noAccount();
				return res.status(gone.status).json(gone.body);
			}
			if (error instanceof NicknameTakenError) {
				return res.status(409).json({
					message: "Error: Another user has this nickname.",
					code: "nickname_taken",
				});
			}
			if (error instanceof NicknameTooSoonError) {
				return res.status(409).json({
					message:
						"Error: You can change the nickname once every 30 days.",
					code: "nickname_change_too_soon",
					nicknameChangeOn: isoDate(error.changeOn),
				});
			}
			logger.error(
				{ db: dbErrorSummary(error) },
				"PUT /me/nickname failed",
			);
			return res.status(500).json({
				message:
					"Error: Could not save the nickname, please try again.",
			});
		}
	}

	async setConsent(req: Request, res: Response) {
		const user = res.locals.user as User;
		const subject = res.locals.subject as string;
		const { opt_in: optIn, text_version: textVersion } = (req.body ??
			{}) as { opt_in?: unknown; text_version?: unknown };

		if (typeof optIn !== "boolean") {
			return res.status(400).json({
				message: "Error: opt_in must be true or false.",
			});
		}
		const knownVersion =
			typeof textVersion === "string" &&
			RANKING_TEXT_VERSIONS.has(textVersion)
				? textVersion
				: null;
		// The opt-out must always work (ADR-002), also from an app that
		// shows a text version that this server does not know.
		if (optIn && !knownVersion) {
			return res.status(400).json({
				message: "Error: text_version does not match a ranking text.",
				code: "ranking_text_version_unknown",
			});
		}

		try {
			await new RankingRepository().setConsent(
				user.id,
				subject,
				optIn,
				knownVersion,
			);
			return res.status(200).json({ optIn });
		} catch (error) {
			if (error instanceof AccountGoneError) {
				const gone = noAccount();
				return res.status(gone.status).json(gone.body);
			}
			if (error instanceof NicknameRequiredError) {
				return res.status(409).json({
					message:
						"Error: Choose a nickname before you join the ranking.",
					code: "nickname_required",
				});
			}
			if (error instanceof AccountTooNewError) {
				return res.status(409).json({
					message:
						"Error: The ranking needs a GitHub account that is 30 days old.",
					code: "ranking_account_too_new",
					eligibleOn: dateOrNull(error.eligibleOn),
				});
			}
			logger.error(
				{ db: dbErrorSummary(error) },
				"PUT /me/ranking/consent failed",
			);
			return res.status(500).json({
				message: "Error: Could not save the choice, please try again.",
			});
		}
	}

	async resetNickname(req: Request, res: Response) {
		const admin = await verifyAdminRequest(req.headers.authorization);
		if (!admin.ok) {
			return res.status(admin.status).json({ message: admin.message });
		}
		const nickname = (req.body as { nickname?: unknown } | undefined)
			?.nickname;
		if (typeof nickname !== "string" || nickname.length > 200) {
			return res.status(400).json({
				message: "Error: nickname must be the text of the nickname.",
			});
		}

		let reset;
		try {
			reset = await new RankingRepository().resetNickname(
				nicknameKey(nickname),
			);
		} catch (error) {
			logger.error(
				{ db: dbErrorSummary(error) },
				"POST /nicknames/reset failed",
			);
			return res.status(500).json({
				message:
					"Error: Could not reset the nickname, please try again.",
			});
		}
		if (!reset) {
			return res
				.status(404)
				.json({ message: "Error: No user has this nickname." });
		}
		logger.info({ admin: admin.admin.username }, "Nickname reset");
		return res.status(204).send();
	}
}
