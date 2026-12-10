import type { NextFunction, Request, RequestHandler, Response } from "express";
import { logger } from "api/lib/logger.js";
import { dbErrorSummary } from "api/lib/db-error.js";

/**
 * Express 4 does not catch a rejected promise from an async route. Node 22
 * then stops the process on the unhandled rejection, so 1 bad request took
 * the API down. The wrapper sends the rejection to errorHandler.
 */
export function asyncHandler(
	handler: (
		req: Request,
		res: Response,
		next: NextFunction,
	) => Promise<unknown>,
): RequestHandler {
	return (req, res, next) => {
		handler(req, res, next).catch(next);
	};
}

/**
 * The last middleware of the app. A 4xx error that a parser marks with
 * expose (malformed JSON, body too large) keeps its status. Any other error
 * answers 500. The log and the body never carry the error text, because a
 * Prisma or a parser message can quote the request values.
 */
export function errorHandler(
	error: unknown,
	_req: Request,
	res: Response,
	// Express treats a middleware as an error handler only with 4 parameters.
	// eslint-disable-next-line @typescript-eslint/no-unused-vars
	_next: NextFunction,
) {
	const status = clientStatus(error);

	if (status === undefined) {
		logger.error({ db: dbErrorSummary(error) }, "Unhandled route error");
	}

	// The default Express handler would print the message and the stack.
	// The response already started, so the only correct end is to close it.
	if (res.headersSent) {
		res.destroy();
		return;
	}

	return status === undefined
		? res
				.status(500)
				.json({ message: "Error: Unable to process the request." })
		: res.status(status).json({ message: "Error: Invalid request." });
}

function clientStatus(error: unknown): number | undefined {
	try {
		const { status, expose } = (error ?? {}) as {
			status?: unknown;
			expose?: unknown;
		};
		return expose === true &&
			typeof status === "number" &&
			status >= 400 &&
			status < 500
			? status
			: undefined;
	} catch {
		return undefined;
	}
}
