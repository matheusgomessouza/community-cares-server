import { Request, Response } from "express";
import { AdminUsersAuthenticateService } from "../services/admin-users/authenticate.js";
import { AdminUsersCreateService } from "api/services/admin-users/create.js";
import { createAccessToken } from "api/services/auth-tokens.js";
import { verifyAdminRequest } from "api/lib/admin-auth.js";
import { passwordVersion } from "api/lib/password-version.js";
import { logger } from "api/lib/logger.js";
import { dbErrorSummary, prismaErrorCode } from "api/lib/db-error.js";

export class AdminUsersController {
	async authenticate(req: Request, res: Response) {
		const { username, password } = req.body ?? {};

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
				// No refresh token: the admin site never renews a session, and
				// its sign-out cannot revoke a token that only the sign-in
				// answer held. That token gave 30 days of admin access after
				// the sign-out.
				const accessToken = await createAccessToken({
					sub: username,
					role: "admin",
					pwv: passwordVersion(admin),
				});

				return res.status(200).json({
					message: "Authentication successfully done.",
					token: accessToken,
				});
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

	// The admin header shows the name. The token holds only the username, so
	// the name comes from the admin that verifyAdminRequest already read.
	async getCurrentAdmin(req: Request, res: Response) {
		const admin = await verifyAdminRequest(req.headers.authorization);
		if (!admin.ok) {
			return res.status(admin.status).json({ message: admin.message });
		}
		return res.status(200).json({ payload: admin.admin });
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
