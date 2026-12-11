import rateLimit from "express-rate-limit";

export const skipInTests = () => process.env.NODE_ENV === "test";

export function createRateLimiter(options: {
	windowMs: number;
	limit: number;
	skip?: () => boolean;
	skipSuccessfulRequests?: boolean;
}) {
	return rateLimit({
		windowMs: options.windowMs,
		limit: options.limit,
		standardHeaders: true,
		legacyHeaders: false,
		skip: options.skip,
		skipSuccessfulRequests: options.skipSuccessfulRequests,
		message: { message: "Too many requests. Try again later." },
	});
}
