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
		handler(req, res, next).catch((error: unknown) =>
			// Express reads a falsy next() argument as success and goes on to
			// the 404 page, so a rejection with null or "" needs a real error.
			next(error || new Error("Route rejected without an error")),
		);
	};
}

/**
 * The last middleware of the app. A 4xx error that a parser marks with
 * expose (malformed JSON, body too large) keeps its status, and so does the
 * 400 of a malformed route parameter. Any other error answers 500. The log
 * and the body never carry the error text, because a Prisma or a parser
 * message can quote the request values.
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
		// Express sets status 400 without expose when a route parameter has a
		// malformed escape, for example DELETE /pending-locations/%.
		const fromClient =
			expose === true || (error instanceof URIError && status === 400);
		return fromClient &&
			typeof status === "number" &&
			status >= 400 &&
			status < 500
			? status
			: undefined;
	} catch {
		return undefined;
	}
}
