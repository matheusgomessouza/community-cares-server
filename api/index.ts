import "dotenv/config";
import cors from "cors";
import express from "express";
import bodyParser from "body-parser";
import pinoHttp from "pino-http";
import { envs } from "env.js";
import { logger } from "api/lib/logger.js";
import { httpLoggerOptions } from "api/lib/http-log.js";
import { errorHandler } from "api/lib/async-handler.js";

import usersRouter from "api/routes/users.js";
import adminUsersRouter from "api/routes/admin-users.js";
import adminPasswordResetRouter from "api/routes/admin-password-reset.js";
import locationsRouter from "api/routes/locations.js";
import pendingLocationsRouter from "api/routes/pending-locations.js";
import authRouter from "api/routes/auth.js";
import { trustRenderAndCloudflare } from "api/lib/trusted-proxies.js";
import uploadsRouter from "api/routes/uploads.js";
import meRouter from "api/routes/me.js";
import nicknamesRouter from "api/routes/nicknames.js";
import assistantRouter from "api/routes/assistant.js";
import routesRouter from "api/routes/routes.js";
import { corsOptions } from "api/lib/allowed-origins.js";
import { setMailTransport } from "api/lib/mailer.js";
import { warnAboutUnusedModels } from "api/services/assistant/ask-model.js";
import { deleteOldAssistantUsage } from "api/services/assistant/delete-old-usage.js";
import { createNodemailerTransport } from "api/lib/nodemailer-transport.js";

/**
 * @swagger
 * components:
 *   securitySchemes:
 *     BearerAuth:
 *       type: http
 *       scheme: bearer
 *       bearerFormat: JWT
 *   schemas:
 *     Coordinates:
 *       type: object
 *       additionalProperties: true
 *       description: Arbitrary JSON object with coordinate data.
 *     CoordinatesInput:
 *       type: object
 *       required: [latitude, longitude]
 *       description: A point on the map. The point (0, 0) is refused.
 *       properties:
 *         latitude:
 *           type: number
 *           minimum: -90
 *           maximum: 90
 *         longitude:
 *           type: number
 *           minimum: -180
 *           maximum: 180
 *     Location:
 *       type: object
 *       properties:
 *         id:
 *           type: integer
 *         name:
 *           type: string
 *         type:
 *           type: string
 *         address:
 *           type: string
 *         contact:
 *           type: string
 *         coords:
 *           $ref: '#/components/schemas/Coordinates'
 *         image_url:
 *           type: string
 *           nullable: true
 *     PendingLocation:
 *       allOf:
 *         - $ref: '#/components/schemas/Location'
 *     AdminUserInput:
 *       type: object
 *       required: [name, username, email, password]
 *       properties:
 *         name:
 *           type: string
 *           maxLength: 100
 *         username:
 *           type: string
 *           maxLength: 50
 *         email:
 *           type: string
 *           format: email
 *           maxLength: 254
 *         password:
 *           type: string
 *           minLength: 8
 *           maxLength: 128
 *     AdminAuthInput:
 *       type: object
 *       required: [username, password]
 *       properties:
 *         username:
 *           type: string
 *         password:
 *           type: string
 *     PasswordResetRequestInput:
 *       type: object
 *       required: [email]
 *       properties:
 *         email:
 *           type: string
 *           format: email
 *     PasswordResetConfirmInput:
 *       type: object
 *       required: [token, password]
 *       properties:
 *         token:
 *           type: string
 *         password:
 *           type: string
 *           minLength: 8
 *           maxLength: 128
 *     PasswordResetTokenValidation:
 *       type: object
 *       properties:
 *         valid:
 *           type: boolean
 *         expiresAt:
 *           type: string
 *           format: date-time
 *     OAuthCodeInput:
 *       type: object
 *       required: [code]
 *       properties:
 *         code:
 *           type: string
 *         env:
 *           type: string
 *           description: Optional environment/channel identifier.
 *         adult_confirmed:
 *           type: boolean
 *           description: Must be true. The person confirmed 18 or older (ADR-002).
 *         adult_text_version:
 *           type: string
 *           description: Version of the 18+ text that the person confirmed.
 *     PendingLocationInput:
 *       type: object
 *       required: [name, type, address, contact, coords, provider]
 *       properties:
 *         name:
 *           type: string
 *         type:
 *           type: string
 *         address:
 *           type: string
 *         contact:
 *           type: string
 *         coords:
 *           $ref: '#/components/schemas/CoordinatesInput'
 *         provider:
 *           type: string
 *           description: Token provider used for validation.
 *           enum: [github, google]
 *         image_url:
 *           type: string
 *           nullable: true
 *           description: Public URL returned by POST /uploads.
 *     ApproveLocationInput:
 *       type: object
 *       required: [id, name, type, address, contact, coords]
 *       properties:
 *         id:
 *           type: integer
 *           description: Pending location id to delete after approval.
 *         name:
 *           type: string
 *         type:
 *           type: string
 *         address:
 *           type: string
 *         contact:
 *           type: string
 *         coords:
 *           $ref: '#/components/schemas/CoordinatesInput'
 *         image_url:
 *           type: string
 *           nullable: true
 *           description: Public URL from the pending location.
 *     UpdateLocationFieldInput:
 *       type: object
 *       required: [field]
 *       properties:
 *         field:
 *           type: object
 *           required: [id, type, info]
 *           properties:
 *             id:
 *               type: integer
 *             type:
 *               type: string
 *               description: Column name to update.
 *             info:
 *               description: New value for the column. For coords, the value follows CoordinatesInput.
 *   responses:
 *     MessageResponse:
 *       description: A simple message response.
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               message:
 *                 type: string
 */
export const app = express();

app.set("trust proxy", trustRenderAndCloudflare);
const port = 8088;

const mailTransport = createNodemailerTransport();

if (!mailTransport && process.env.NODE_ENV === "production") {
	throw new Error(
		"No mail transport configured. Set SMTP_HOST to send password reset email.",
	);
}

setMailTransport(mailTransport);

app.use(pinoHttp(httpLoggerOptions(logger)));

app.use(bodyParser.json());
app.use(cors(corsOptions(envs.FRONTEND_ORIGIN, envs.ADMIN_FRONTEND_URL)));
app.use("/api-docs", apiDocs());

app.use("/auth", authRouter);
app.use("/users", usersRouter);
app.use("/admin-users/password-reset", adminPasswordResetRouter);
app.use("/admin-users", adminUsersRouter);
app.use("/locations", locationsRouter);
app.use("/pending-locations", pendingLocationsRouter);
app.use("/uploads", uploadsRouter);
app.use("/me", meRouter);
app.use("/nicknames", nicknamesRouter);
app.use("/assistant", assistantRouter);
app.use("/routes", routesRouter);

/**
 * @swagger
 * /:
 *   get:
 *     summary: Health check
 *     description: Returns a simple message indicating the server is running.
 *     tags: [Misc]
 *     responses:
 *       200:
 *         description: Server is running
 *         content:
 *           text/plain:
 *             schema:
 *               type: string
 *               example: Server is running
 */
app.get("/", (req, res) => {
	res.send("Server is running");
});

app.use(errorHandler);

/**
 * The spec is parsed from the JSDoc of every route file. The free Render
 * instance sleeps and boots on a user request, so the docs load on their
 * first request and not in the boot.
 */
function apiDocs(): express.RequestHandler {
	const router = express.Router();
	let ready: Promise<void> | undefined;

	return (req, res, next) => {
		ready ??= Promise.all([
			import("swagger-ui-express"),
			import("../swagger.js"),
		]).then(([{ default: swaggerUi }, { default: swaggerSpec }]) => {
			router.use(swaggerUi.serve, swaggerUi.setup(swaggerSpec));
		});
		ready.then(() => router(req, res, next), next);
	};
}

if (process.env.NODE_ENV !== "test") {
	app.listen(port, "0.0.0.0", () => {
		logger.info({ port }, `Server is running on port ${port}`);
	});
	warnAboutUnusedModels();
	// Not awaited: a slow or closed database must not delay the port.
	void deleteOldAssistantUsage();
}
