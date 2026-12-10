/**
 * Returns the Prisma error code (P2002, P2025, P1001...) or undefined.
 * The check reads the code field, because the Prisma error classes are not
 * available where the tests replace @prisma/client.
 */
export function prismaErrorCode(error: unknown): string | undefined {
	if (typeof error !== "object" || error === null) return undefined;

	// A getter or a Proxy can throw here, and this code runs inside a catch.
	try {
		const { code, errorCode } = error as {
			code?: unknown;
			errorCode?: unknown;
		};
		const value = code ?? errorCode;

		return typeof value === "string" && /^P\d{4}$/.test(value)
			? value
			: undefined;
	} catch {
		return undefined;
	}
}

/**
 * For errors that are not only Prisma errors: also keeps a Node or SMTP
 * error code (ECONNECTION, EAUTH) and the HTTP or SMTP status number. The
 * message stays out, because an SMTP answer can quote the address.
 */
export function errorSummary(error: unknown): {
	name?: string;
	code?: string;
	status?: number;
} {
	const summary: { name?: string; code?: string; status?: number } =
		dbErrorSummary(error);

	try {
		const fields = error as {
			code?: unknown;
			status?: unknown;
			statusCode?: unknown;
			responseCode?: unknown;
		};
		if (
			summary.code === undefined &&
			typeof fields.code === "string" &&
			/^E[A-Z_]{1,31}$/.test(fields.code)
		) {
			summary.code = fields.code;
		}
		const status = [
			fields.status,
			fields.statusCode,
			fields.responseCode,
		].find((value) => Number.isInteger(value));
		if (typeof status === "number") summary.status = status;
	} catch {
		// The name from dbErrorSummary is enough when a getter throws.
	}

	return summary;
}

/**
 * The log gets the error class and the Prisma code only. A Prisma validation
 * message quotes the values of the query, and an admin create carries the
 * password hash.
 */
export function dbErrorSummary(error: unknown): {
	name?: string;
	code?: string;
} {
	try {
		return {
			name: error instanceof Error ? String(error.name) : typeof error,
			code: prismaErrorCode(error),
		};
	} catch {
		return { name: "unreadable error" };
	}
}
