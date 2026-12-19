import { Request, Response } from "express";
import { logger } from "api/lib/logger.js";
import { isoDate } from "api/lib/brt-date.js";
import { verifyUserRequest } from "api/lib/user-auth.js";
import { dbErrorSummary } from "api/lib/db-error.js";
import { UsersRepository } from "api/repositories/users-repository.js";

export class MeController {
	// ADR-002: this answer is the access and portability copy of everything
	// that the server keeps about the user. A new table for the user adds
	// its rows here.
	async get(req: Request, res: Response) {
		const check = await verifyUserRequest(req.headers.authorization);
		if (!check.ok) return res.status(check.status).json(check.body);

		const { user } = check;
		return res.status(200).json({
			account: {
				provider: user.provider,
				providerUserId: user.providerUserId,
				adultConfirmedOn: isoDate(user.adultConfirmedOn),
				adultTextVersion: user.adultTextVersion,
				rankingEligibleOn: user.rankingEligibleOn
					? isoDate(user.rankingEligibleOn)
					: null,
			},
		});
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
