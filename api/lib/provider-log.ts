// An answer of GitHub or Google can hold the profile, a token or a user id,
// also when it is an error: the GitHub rate limit message names the user ID.
// The sign-in log keeps the HTTP status, the size and an error code that has
// the form of an enum (bad_verification_code, UNAUTHENTICATED), never a free
// text. A JSON.parse error stays out too, because its message quotes the
// first 10 characters of the text.

type ProviderReply = {
	status: number;
	statusText: string;
	// Optional because the log line must never throw: a failed e-mail lookup
	// only skips the e-mail, it must not fail the sign-in.
	headers?: { get(name: string): string | null };
};

const ERROR_CODE = /^[A-Za-z_]{1,64}$/;

// GitHub OAuth answers { error: "bad_verification_code" }. Google answers
// { error: "invalid_grant" } for OAuth and { error: { status: "..." } } for
// the People API.
export function providerCode(json: unknown): string | undefined {
	if (!json || typeof json !== "object") return undefined;
	const { error } = json as { error?: unknown };
	const code =
		error && typeof error === "object"
			? (error as { status?: unknown }).status
			: error;
	return typeof code === "string" && ERROR_CODE.test(code) ? code : undefined;
}

export function providerReply(
	res: ProviderReply,
	text: string,
	json?: unknown,
) {
	return {
		status: res.status,
		statusText: res.statusText,
		contentType: res.headers?.get("content-type") ?? undefined,
		length: text.length,
		code: providerCode(json),
	};
}

// A GaxiosError of google-auth-library carries the request and the answer of
// Google as enumerable fields, and the pino error serializer copies them.
// gaxios 6 sets no own name, so the class name tells the error apart.
export function providerError(err: unknown) {
	if (!(err instanceof Error)) return { errorName: typeof err };
	const { response, status } = err as {
		response?: { status?: unknown; data?: unknown };
		status?: unknown;
	};
	const httpStatus = response?.status ?? status;
	return {
		errorName: err.name === "Error" ? err.constructor.name : err.name,
		status: typeof httpStatus === "number" ? httpStatus : undefined,
		code: providerCode(response?.data),
	};
}
