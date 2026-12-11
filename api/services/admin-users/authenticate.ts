import { randomBytes } from "node:crypto";
import argon2 from "argon2";
import type { AdminUser } from "@prisma/client";
import { AdminUsersRepository } from "api/repositories/admin-users-repository.js";

let unknownUserHash: Promise<string> | undefined;

/**
 * argon2 also runs for an unknown username. Before, an unknown username got
 * a fast 401 with its own message, so a client could list the admin names.
 */
function hashForUnknownUser(): Promise<string> {
	unknownUserHash ??= argon2
		.hash(randomBytes(32).toString("hex"))
		.catch((error: unknown) => {
			unknownUserHash = undefined;
			throw error;
		});
	return unknownUserHash;
}

export class AdminUsersAuthenticateService {
	async authenticate(
		username: string,
		password: string,
	): Promise<AdminUser | null> {
		const user = await new AdminUsersRepository().findByUsername(username);
		const hash = user?.password ?? (await hashForUnknownUser());
		const match = await argon2.verify(hash, password);

		return user && match ? user : null;
	}
}
