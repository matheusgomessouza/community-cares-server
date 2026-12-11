import type { NextFunction, Request, Response } from "express";

/**
 * These routes answer with tokens or session data. A browser or proxy cache
 * must not keep the answer.
 */
export function noStore(_req: Request, res: Response, next: NextFunction) {
	res.set("Cache-Control", "no-store");
	next();
}
