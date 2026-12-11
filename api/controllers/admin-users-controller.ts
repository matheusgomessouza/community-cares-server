import { Request, Response } from "express";
import { AdminUsersAuthenticateService } from "../services/admin-users/authenticate.js";
import { AdminUsersCreateService } from "api/services/admin-users/create.js";
import {
	createAccessToken,
	createRefreshToken,
	setRefreshCookie,
} from "api/services/auth-tokens.js";
import { RefreshTokensRepository } from "api/repositories/refresh-tokens-repository.js";
import { verifyAdminRequest } from "api/lib/admin-auth.js";
import { passwordVersion } from "api/lib/password-version.js";
import { logger } from "api/lib/logger.js";
import { dbErrorSummary, prismaErrorCode } from "api/lib/db-error.js";

export class AdminUsersController {
	async authenticate(req: Request, res: Response) {
		const { username, password, env } = req.body ?? {};

		// A non-string value reached Prisma and argon2 and answered 500.
		if (
			typeof username !== "string" ||
			typeof password !== "string" ||
			!username ||
			!password
		) {
			return res
				.status(400)
				.json({ message: "Error: Username and password are required" });
		}

		const adminUsersAuthenticateService =
			new AdminUsersAuthenticateService();

		try {
			const admin = await adminUsersAuthenticateService.authenticate(
				username,
				password,
			);

			if (!admin) {
				return res
					.status(401)
					.json({ message: "Error: Invalid username or password." });
			} else {
				const accessToken = await createAccessToken({
					sub: username,
					role: "admin",
					pwv: passwordVersion(admin),
				});
				const refreshToken = await createRefreshToken({
					sub: username,
					role: "admin",
					pwv: passwordVersion(admin),
				});

				const repo = new RefreshTokensRepository();
				await repo.save(refreshToken, username);

				if (env === "web") {
					setRefreshCookie(res, refreshToken);
					return res
						.status(200)
						.json({ message: "Authentication successfully done." });
				} else {
					return res.status(200).json({
						message: "Authentication successfully done.",
						token: accessToken,
						refresh_token: refreshToken,
					});
				}
			}
		} catch (error) {
			logger.error(
				{ db: dbErrorSummary(error) },
				"POST /admin-users/authenticate failed",
			);
			res.status(500).json({
				message: "Error: Unable to authenticate, please try again.",
			});
		}
	}

	async createAdminUser(req: Request, res: Response) {
		// The owner decided on 2026-12-09 that only an admin creates another
		// admin. An open sign-up gave any person the admin role.
		const admin = await verifyAdminRequest(req.headers.authorization);
		if (!admin.ok) {
			return res.status(admin.status).json({ message: admin.message });
		}

		const { name, username, email, password } = req.body;

		try {
			const adminUsersCreateService = new AdminUsersCreateService();
			const response = await adminUsersCreateService.createAdminUser(
				name,
				username,
				email,
				password,
			);

			res.status(201).json({ message: response.message });
		} catch (error) {
			if (prismaErrorCode(error) === "P2002") {
				return res.status(400).json({
					message: "Error: This username is already in use.",
				});
			}
			logger.error(
				{ db: dbErrorSummary(error) },
				"POST /admin-users failed",
			);
			res.status(500).json({
				message:
					"Error: Unable to create the admin user, please try again.",
			});
		}
	}
}
