import { exchangeCodeGithub } from "api/lib/github.js";
import { exchangeCodeGoogle } from "api/lib/google.js";
import { Request, Response } from "express";
import { logger } from "api/lib/logger.js";
import { dbErrorSummary } from "api/lib/db-error.js";
import {
	createAccessToken,
	createRefreshToken,
	setRefreshCookie,
} from "api/services/auth-tokens.js";
import fetch, { type RequestInit } from "node-fetch";
import { RefreshTokensRepository } from "api/repositories/refresh-tokens-repository.js";
import { UsersRepository } from "api/repositories/users-repository.js";
import { isAdultConfirmation } from "api/lib/legal-versions.js";
import { brtDate } from "api/lib/brt-date.js";

type OAuthTokenResponse = {
	access_token?: string;
	id_token?: string;
	refresh_token?: string;
};

type GitHubUserResponse = {
	id: number | string;
	name?: string | null;
	login?: string | null;
	avatar_url?: string | null;
	email?: string | null;
	created_at?: string | null;
};

const RANKING_MIN_ACCOUNT_AGE_MS = 30 * 24 * 60 * 60 * 1000;

// ADR-002: a GitHub account joins the ranking 30 days after its creation. The
// server keeps this date and not the creation date.
function rankingEligibleOn(createdAt: string | undefined): Date | null {
	const created = createdAt ? Date.parse(createdAt) : NaN;
	if (Number.isNaN(created)) return null;
	return brtDate(new Date(created + RANKING_MIN_ACCOUNT_AGE_MS));
}

// ADR-002 makes the whole service 18+: the app and the website. The check runs
// before the code exchange, so the provider never gives a token for the code of
// an unconfirmed sign-in.
function refuseWithoutAdultConfirmation(
	confirmed: unknown,
	version: unknown,
	res: Response,
): boolean {
	if (isAdultConfirmation(confirmed, version)) return false;
	res.status(400).json({
		message: "Confirm that you are 18 or older.",
		code: "adult_confirmation_required",
	});
	return true;
}

type GitHubEmailResponse = {
	email?: string | null;
	primary?: boolean;
};

type GooglePeopleResponse = {
	names?: { displayName?: string }[];
	photos?: { url?: string }[];
	emailAddresses?: { value?: string }[];
	resourceName?: string;
};

type ProviderReply = {
	status: number;
	statusText: string;
	headers?: { get(name: string): string | null };
};

// A provider answer can hold the name and the e-mail of the person who signs
// in, also when it is an error or does not parse. The log keeps the status,
// the size and the error message of GitHub ({ message }) or Google
// ({ error: { message } }), never the answer. A JSON.parse error is left out
// too, because its message quotes the start of the text. The log line must
// not throw: the /user/emails failure only skips the e-mail.
function providerReply(res: ProviderReply, text: string, json?: unknown) {
	return {
		status: res.status,
		statusText: res.statusText,
		contentType: res.headers?.get("content-type") ?? undefined,
		length: text.length,
		message: providerMessage(json),
	};
}

function providerMessage(json: unknown): string | undefined {
	if (!json || typeof json !== "object") return undefined;
	const { message, error } = json as {
		message?: unknown;
		error?: { message?: unknown } | null;
	};
	const text =
		typeof message === "string"
			? message
			: typeof error?.message === "string"
				? error.message
				: undefined;
	return text?.slice(0, 200);
}

export class UsersController {
	async fetchGithubProfile(providerAccessToken: string) {
		if (!providerAccessToken) {
			throw new Error("No GitHub access token provided");
		}

		const headers = {
			Authorization: `Bearer ${providerAccessToken}`,
			Accept: "application/vnd.github.v3+json",
			"User-Agent": "community-cares-server",
		};

		const userRes = await fetch("https://api.github.com/user", {
			method: "GET",
			headers,
		} as RequestInit);

		const userText = await userRes.text();
		let userJson: GitHubUserResponse | null = null;
		try {
			userJson = JSON.parse(userText) as GitHubUserResponse;
		} catch {
			logger.error(
				providerReply(userRes, userText),
				"Failed to parse GitHub /user response as JSON",
			);
			throw new Error("Failed to parse GitHub user profile");
		}

		if (!userRes.ok) {
			logger.error(
				providerReply(userRes, userText, userJson),
				"GitHub /user returned non-OK",
			);
			throw new Error("Failed to fetch GitHub user profile");
		}

		let email = userJson.email ?? undefined;
		if (!email) {
			const emailsRes = await fetch(
				"https://api.github.com/user/emails",
				{
					method: "GET",
					headers,
				} as RequestInit,
			);

			const emailsText = await emailsRes.text();
			let emailsJson: unknown = null;
			try {
				emailsJson = JSON.parse(emailsText);
			} catch {
				emailsJson = null;
			}

			if (emailsRes.ok && Array.isArray(emailsJson)) {
				const list = emailsJson as GitHubEmailResponse[];
				const primary = list.find((e) => e.primary) || list[0];
				email = primary?.email ?? undefined;
			} else {
				logger.warn(
					providerReply(emailsRes, emailsText, emailsJson),
					"Could not fetch GitHub emails or no emails available",
				);
			}
		}

		return {
			providerId: String(userJson.id),
			name: userJson.name || userJson.login || "",
			avatar_url: userJson.avatar_url ?? undefined,
			email,
			createdAt: userJson.created_at ?? undefined,
		};
	}

	// The catch of the sign-in logs the whole error. A Prisma error can quote
	// the host and the query, so the session save logs only its summary.
	private async saveSession(
		res: Response,
		refreshToken: string,
		subject: string,
		accountId: string | null = null,
	) {
		try {
			await new RefreshTokensRepository().save(
				refreshToken,
				subject,
				accountId,
			);
			return true;
		} catch (err) {
			logger.error(
				{ db: dbErrorSummary(err) },
				"Could not save the session",
			);
			res.status(500).json({ message: "Failed to save the session" });
			return false;
		}
	}

	async authenticateWithGitHub(req: Request, res: Response) {
		const {
			code,
			env,
			code_verifier,
			adult_confirmed,
			adult_text_version,
		} = req.body;

		if (!code) {
			return res.status(400).json({ message: "Code is required" });
		}

		if (
			refuseWithoutAdultConfirmation(
				adult_confirmed,
				adult_text_version,
				res,
			)
		) {
			return;
		}

		// Every sign-in that is not the website uses the mobile OAuth App.
		const isMobile = env !== "web";

		try {
			const response = (await exchangeCodeGithub(
				code,
				code_verifier,
				env,
			)) as OAuthTokenResponse | null;
			if (!response) {
				logger.error("exchangeCodeGithub returned null/undefined");
				return res
					.status(500)
					.json({ message: "Failed to exchange code with GitHub" });
			}

			const providerAccessToken = response.access_token;
			if (!providerAccessToken) {
				logger.error(
					{ response },
					"No access_token returned by exchangeCodeGithub",
				);
				return res.status(500).json({
					message: "Failed to retrieve GitHub access token",
				});
			}

			let profile;
			try {
				profile = await this.fetchGithubProfile(providerAccessToken);
			} catch (err) {
				logger.error({ err }, "Error fetching GitHub profile");
				return res
					.status(500)
					.json({ message: "Failed to fetch GitHub profile" });
			}

			// The website has no account record, so the server keeps no 18+
			// confirmation for a website sign-in. It only checks it above.
			let accountId: string | null = null;
			if (isMobile) {
				try {
					const account = await new UsersRepository().recordSignIn({
						provider: "github",
						providerUserId: profile.providerId,
						adultConfirmedOn: brtDate(),
						adultTextVersion: adult_text_version,
						rankingEligibleOn: rankingEligibleOn(profile.createdAt),
					});
					accountId = account.id;
				} catch (err) {
					logger.error(
						{ db: dbErrorSummary(err) },
						"Could not save the mobile account",
					);
					return res
						.status(500)
						.json({ message: "Failed to save the account" });
				}
			}

			const userPayload = {
				sub: `github:${profile.providerId}`,
				provider: "github",
				providerId: profile.providerId,
				name: profile.name,
				avatar_url: profile.avatar_url,
				email: profile.email,
			};

			const accessToken = await createAccessToken(userPayload);
			const refreshToken = await createRefreshToken(userPayload);

			if (
				!(await this.saveSession(
					res,
					refreshToken,
					userPayload.sub,
					accountId,
				))
			) {
				return;
			}

			if (env === "web") {
				setRefreshCookie(res, refreshToken);
				return res
					.status(200)
					.json({ message: "Authentication successful" });
			} else {
				return res.status(200).json({
					access_token: accessToken,
					refresh_token: refreshToken,
					provider: { access_token: providerAccessToken },
				});
			}
		} catch (error: unknown) {
			// The message can carry the upstream response and the client id.
			// Keep it in the log and return a fixed message to the caller.
			logger.error({ err: error }, "Error exchanging code for token");
			return res.status(500).json({
				message: "Failed to exchange the GitHub code",
			});
		}
	}

	async fetchGoogleProfile(tokens: {
		access_token?: string;
		id_token?: string;
	}) {
		if (tokens.access_token) {
			const res = await fetch(
				"https://people.googleapis.com/v1/people/me?personFields=names,photos,emailAddresses",
				{
					method: "GET",
					headers: { Authorization: `Bearer ${tokens.access_token}` },
				} as RequestInit,
			);

			const text = await res.text();
			let json: GooglePeopleResponse | null = null;
			try {
				json = JSON.parse(text) as GooglePeopleResponse;
			} catch {
				logger.error(
					providerReply(res, text),
					"Failed to parse Google People API response",
				);
				throw new Error("Failed to parse Google profile");
			}

			if (!res.ok) {
				logger.error(
					providerReply(res, text, json),
					"Google People API returned non-OK",
				);
				throw new Error("Failed to fetch Google profile");
			}

			const name = json.names?.[0]?.displayName ?? "";
			const avatar_url = json.photos?.[0]?.url ?? undefined;
			const email = json.emailAddresses?.[0]?.value ?? undefined;
			const providerId =
				json.resourceName?.replace("people/", "") || undefined;

			return { providerId, name, avatar_url, email };
		}

		if (tokens.id_token) {
			try {
				const parts = tokens.id_token.split(".");
				const payload = JSON.parse(
					Buffer.from(parts[1], "base64").toString(),
				);
				return {
					providerId: payload.sub,
					name: payload.name,
					avatar_url: payload.picture,
					email: payload.email,
				};
			} catch (err) {
				logger.error(
					{ errorName: err instanceof Error ? err.name : typeof err },
					"Failed to decode Google id_token",
				);
				throw new Error("Failed to decode Google id_token");
			}
		}

		throw new Error("No token available to fetch Google profile");
	}

	async authenticateWithGoogle(req: Request, res: Response) {
		const { code, env, adult_confirmed, adult_text_version } = req.body;

		if (!code) {
			return res.status(400).json({ message: "Code is required" });
		}
		if (
			refuseWithoutAdultConfirmation(
				adult_confirmed,
				adult_text_version,
				res,
			)
		) {
			return;
		}

		try {
			const response = (await exchangeCodeGoogle(
				code,
			)) as OAuthTokenResponse | null;
			if (!response) {
				logger.error("exchangeCodeGoogle returned null/undefined");
				return res
					.status(500)
					.json({ message: "Failed to exchange code with Google" });
			}

			const providerAccessToken = response.access_token;
			const idToken = response.id_token;

			let profile;
			try {
				profile = await this.fetchGoogleProfile({
					access_token: providerAccessToken,
					id_token: idToken,
				});
			} catch (err) {
				logger.error({ err }, "Error fetching Google profile");
				return res
					.status(500)
					.json({ message: "Failed to fetch Google profile" });
			}

			const userPayload = {
				sub: `google:${profile.providerId}`,
				provider: "google",
				providerId: profile.providerId,
				name: profile.name,
				avatar_url: profile.avatar_url,
				email: profile.email,
			};

			const accessToken = await createAccessToken(userPayload);
			const refreshToken = await createRefreshToken(userPayload);

			if (!(await this.saveSession(res, refreshToken, userPayload.sub))) {
				return;
			}

			if (env === "web") {
				setRefreshCookie(res, refreshToken);
				return res
					.status(200)
					.json({ message: "Authentication successful" });
			} else {
				return res.status(200).json({
					access_token: accessToken,
					refresh_token: refreshToken,
					provider: {
						access_token: providerAccessToken,
						id_token: idToken,
					},
				});
			}
		} catch (error) {
			logger.error({ err: error }, "Error exchanging code for token");
			// The error message can quote the Google answer. The caller gets a
			// fixed text, as in the GitHub sign-in.
			return res.status(500).json({
				message: "Failed to exchange the Google code",
			});
		}
	}
}
