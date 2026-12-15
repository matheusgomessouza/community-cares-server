import { Request, Response } from "express";
import { z } from "zod";
import { AdminUsersAuthenticateService } from "../services/admin-users/authenticate.js";
import {
	AdminUsersCreateService,
	DuplicateAdminEmailError,
} from "api/services/admin-users/create.js";
import { createAccessToken } from "api/services/auth-tokens.js";
import { verifyAdminRequest } from "api/lib/admin-auth.js";
import { passwordVersion } from "api/lib/password-version.js";
import { logger } from "api/lib/logger.js";
import { dbErrorSummary, prismaErrorCode } from "api/lib/db-error.js";

const notBlank = (max: number) =>
	z
		.string()
		.max(max)
		.refine((value) => value.trim().length > 0);

// The password rule is the rule of the password reset
// (admin-password-reset-controller.ts), so both ways to set a password agree.
const newAdminSchema = z.object({
	name: notBlank(100),
	username: notBlank(50),
	email: z.email().max(254),
	password: z.string().min(8).max(128),
});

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

		const parsed = newAdminSchema.safeParse(req.body);
		if (!parsed.success) {
			return res.status(400).json({
				message:
					"Error: Send a name, a username, a valid e-mail and a password of 8 to 128 characters.",
			});
		}
		const { name, username, email, password } = parsed.data;

		try {
			const adminUsersCreateService = new AdminUsersCreateService();
			const response = await adminUsersCreateService.createAdminUser(
				name,
				username,
				email,
				password,
			);

			logger.info(
				{ createdBy: admin.admin.username, adminUserId: response.id },
				"admin user created",
			);
			res.status(201).json({ message: response.message });
		} catch (error) {
			if (error instanceof DuplicateAdminEmailError) {
				return res.status(400).json({
					message: "Error: This e-mail is already in use.",
				});
			}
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
