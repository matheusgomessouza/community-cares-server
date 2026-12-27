import type { Request, RequestHandler, Response } from "express";
import rateLimit from "express-rate-limit";

export const skipInTests = () => process.env.NODE_ENV === "test";

export function createRateLimiter(options: {
	windowMs: number;
	limit: number;
	skip?: () => boolean;
	skipSuccessfulRequests?: boolean;
	keyGenerator?: (req: Request, res: Response) => string;
	message?: Record<string, string>;
	handler?: RequestHandler;
}) {
	return rateLimit({
		windowMs: options.windowMs,
		limit: options.limit,
		standardHeaders: true,
		legacyHeaders: false,
		skip: options.skip,
		skipSuccessfulRequests: options.skipSuccessfulRequests,
		...(options.keyGenerator ? { keyGenerator: options.keyGenerator } : {}),
		...(options.handler ? { handler: options.handler } : {}),
		message: options.message ?? {
			message: "Too many requests. Try again later.",
		},
	});
}
