import { GoogleAuth } from "google-auth-library";

const PROJECT_ID = "secrets-manager-494502";
const PREFIX = "ccs-";
const SCOPES = ["https://www.googleapis.com/auth/cloud-platform"];
const TIMEOUT_MS = 8000;

/** Secrets the app reads on import. See `server.ts` for the load order. */
const SECRET_NAMES = [
	"AUTH_SECRET_KEY",
	"REFRESH_SECRET_KEY",
	"DATABASE_URL",
	"GITHUB_CLIENT_SECRET",
	"GITHUB_CLIENT_SECRET_WEB_PRD",
	"GOOGLE_SECRET",
	"AWS_ACCESS_KEY_ID",
	"AWS_SECRET_ACCESS_KEY",
] as const;

/**
 * Secrets that only a feature turned on by a plain Render variable needs.
 * The boot reads one only when its feature is on, because GCP can answer 403
 * instead of 404 for a secret that does not exist, and that would stop a boot
 * that never needed the secret.
 */
const FEATURE_SECRETS = [
	{ name: "SMTP_PASS", isOn: () => Boolean(process.env.SMTP_USER) },
	{
		name: "GROQ_API_KEY",
		isOn: () => assistantUses("ASSISTANT_GROQ_MODELS"),
	},
	{
		name: "OPENROUTER_API_KEY",
		isOn: () => assistantUses("ASSISTANT_OPENROUTER_MODELS"),
	},
	{
		name: "GOOGLE_ROUTES_API_KEY",
		isOn: () => process.env.ROUTES_ENABLED === "true",
	},
] as const;

// The string "false" is truthy, so the switch needs the exact value. The
// models variable tells which providers the owner created a secret for.
function assistantUses(modelsVariable: string): boolean {
	return (
		process.env.ASSISTANT_ENABLED === "true" &&
		Boolean(process.env[modelsVariable]?.trim())
	);
}

function buildAuth(): GoogleAuth {
	const inline = process.env.GCP_SA_KEY;

	if (inline) {
		let credentials: Record<string, unknown>;

		try {
			credentials = JSON.parse(inline) as Record<string, unknown>;
		} catch {
			// A SyntaxError message quotes the input back. The input here is a
			// private key, so the message would put key material in the log.
			throw new Error("GCP_SA_KEY is not valid JSON");
		}

		return new GoogleAuth({ credentials, scopes: SCOPES });
	}

	// Render has no OIDC federation on the free plan, so the service account
	// key is mounted as a file and found through Application Default
	// Credentials. A GCP-hosted runtime gets here with a metadata token and
	// needs no key at all.
	return new GoogleAuth({ scopes: SCOPES });
}

/**
 * A 403 can mean a missing IAM grant or a closed billing account, and only
 * the body tells which. The log gets the status and the reason codes only,
 * because they are fixed upper-case words and cannot carry other text.
 */
async function errorReason(response: Response): Promise<string> {
	try {
		const body = (await response.json()) as {
			error?: { status?: unknown; details?: { reason?: unknown }[] };
		};
		const details = Array.isArray(body.error?.details)
			? body.error.details
			: [];
		const codes = [
			body.error?.status,
			...details.map((detail) => detail?.reason),
		].filter(
			(code): code is string =>
				typeof code === "string" && /^[A-Z][A-Z_]{0,63}$/.test(code),
		);
		// The answer chooses the length of details. The message keeps at most
		// 5 unique codes, so 1 answer cannot write a very long log line.
		const unique = [...new Set(codes)].slice(0, 5);

		return unique.length > 0 ? ` (${unique.join(", ")})` : "";
	} catch {
		return "";
	}
}

async function readSecret(name: string, token: string): Promise<string> {
	const url =
		`https://secretmanager.googleapis.com/v1/projects/${PROJECT_ID}` +
		`/secrets/${PREFIX}${name}/versions/latest:access`;

	let response: Response;

	try {
		response = await fetch(url, {
			headers: { Authorization: `Bearer ${token}` },
			signal: AbortSignal.timeout(TIMEOUT_MS),
		});
	} catch {
		// Without the timeout a stalled connection hangs the boot forever and
		// writes nothing to the log.
		throw new Error(
			`Secret Manager did not answer within ${TIMEOUT_MS} ms for ${PREFIX}${name}`,
		);
	}

	if (!response.ok) {
		const reason = await errorReason(response);
		throw new Error(
			`Secret Manager returned HTTP ${response.status}${reason} for ${PREFIX}${name}`,
		);
	}

	const body = (await response.json()) as { payload?: { data?: string } };
	const encoded = body.payload?.data;

	if (!encoded) {
		throw new Error(`Secret ${PREFIX}${name} has no payload`);
	}

	return Buffer.from(encoded, "base64").toString("utf8");
}

export async function loadSecrets(): Promise<void> {
	const client = await buildAuth().getClient();
	const { token } = await client.getAccessToken();

	if (!token) {
		throw new Error("Could not obtain a Google Cloud access token");
	}

	const names: string[] = [
		...SECRET_NAMES,
		...FEATURE_SECRETS.filter(({ isOn }) => isOn()).map(({ name }) => name),
	];

	const entries = await Promise.all(
		names.map(
			async (name) => [name, await readSecret(name, token)] as const,
		),
	);

	for (const [name, value] of entries) {
		if (!value || value === "__unset__") {
			throw new Error(
				`Secret ${PREFIX}${name} is empty or still a placeholder`,
			);
		}

		process.env[name] = value;
	}
}
