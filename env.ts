import { z } from "zod";
import { config } from "dotenv";
import path from "path";

const environment = process.env.NODE_ENV || "local";
const envFile = environment === "production" ? ".env.prod" : ".env.local";

// Load the environment-specific .env file
config({ path: path.resolve(process.cwd(), envFile) });

const baseSchema = z.object({
	AUTH_SECRET_KEY: z.string(),
	DATABASE_URL: z.string(),
	GITHUB_CLIENT_ID: z.string(),
	GITHUB_CLIENT_SECRET: z.string(),
	GOOGLE_CLIENT_ID: z.string(),
	GOOGLE_REDIRECT_URI: z.url(),
	GOOGLE_SECRET: z.string(),
	REFRESH_SECRET_KEY: z.string(),
	FRONTEND_ORIGIN: z.string(),
	AWS_REGION: z.string(),
	AWS_ACCESS_KEY_ID: z.string(),
	AWS_SECRET_ACCESS_KEY: z.string(),
	S3_BUCKET: z.string(),
	S3_PUBLIC_BASE_URL: z.url(),
	ADMIN_FRONTEND_URL: z.url().default("http://localhost:3000"),
	LOG_LEVEL: z
		.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
		.optional(),
	PASSWORD_RESET_TOKEN_TTL_MINUTES: z.coerce
		.number()
		.int()
		.min(5)
		.max(120)
		.default(30),
	SMTP_HOST: z.string().min(1).optional(),
	SMTP_PORT: z.coerce.number().int().min(1).max(65535).optional(),
	SMTP_SECURE: z
		.enum(["true", "false"])
		.transform((value) => value === "true")
		.optional(),
	SMTP_USER: z.string().trim().min(1).optional(),
	SMTP_PASS: z.string().min(1).optional(),
	SMTP_FROM: z.string().min(1).optional(),
	ASSISTANT_ENABLED: z.string().optional(),
	ASSISTANT_OPENROUTER_MODELS: z.string().optional(),
	ASSISTANT_APP_DAILY_LIMIT: z.coerce.number().int().min(1).default(45),
});

const envSchema =
	environment === "production"
		? baseSchema.extend({
				// The default is for local work. In production it would put localhost
				// in the reset link and in the CORS list.
				ADMIN_FRONTEND_URL: z.url(),
				GITHUB_CLIENT_ID_WEB_PRD: z.string(),
				GITHUB_CLIENT_SECRET_WEB_PRD: z.string(),
			})
		: baseSchema.extend({
				GITHUB_CLIENT_ID_WEB_DEV: z.string(),
				GITHUB_CLIENT_SECRET_WEB_DEV: z.string(),
			});

// OpenRouter bills a model id without ":free", so the boot stops on one.
export const envs = envSchema
	.refine(
		(values) =>
			values.ASSISTANT_ENABLED !== "true" ||
			(values.ASSISTANT_OPENROUTER_MODELS ?? "")
				.split(",")
				.map((model) => model.trim())
				.every((model) => !model || model.endsWith(":free")),
		{
			path: ["ASSISTANT_OPENROUTER_MODELS"],
			message:
				'Every id in ASSISTANT_OPENROUTER_MODELS must end in ":free"',
		},
	)
	.parse(process.env);
