import * as jose from "jose";

type Stored = {
	userId?: string;
	expiresAt?: number;
};

/**
 * Only sessions that a sign-in or a refresh created enter the map. A token
 * that is not in the map reads as revoked, so revoke deletes the entry.
 * Before, logout stored any string that a client sent, with no limit.
 */
const store = new Map<string, Stored>();

function expiresAtMs(token: string): number | undefined {
	try {
		const { exp } = jose.decodeJwt(token);
		// exp is in seconds and Date.now() is in milliseconds. The store kept
		// the seconds, so the second refresh of a session got 401.
		return typeof exp === "number" ? exp * 1000 : undefined;
	} catch {
		return undefined;
	}
}

export class RefreshTokensRepository {
	async save(token: string, userId?: string) {
		const now = Date.now();
		for (const [key, item] of store) {
			if (item.expiresAt !== undefined && item.expiresAt <= now) {
				store.delete(key);
			}
		}

		store.set(token, { userId, expiresAt: expiresAtMs(token) });
	}

	async revoke(token: string) {
		store.delete(token);
	}

	/**
	 * Reads and deletes in 1 synchronous step. With isRevoked and then revoke,
	 * 2 refreshes of one token could both pass the read and both get a new
	 * session.
	 */
	async consume(token: string) {
		const item = store.get(token);
		store.delete(token);
		return (
			item !== undefined &&
			(item.expiresAt === undefined || Date.now() < item.expiresAt)
		);
	}

	async isRevoked(token: string) {
		const item = store.get(token);
		if (!item) return true;
		if (item.expiresAt !== undefined && Date.now() >= item.expiresAt) {
			store.delete(token);
			return true;
		}
		return false;
	}

	async revokeAllForUser(userId: string) {
		for (const [key, item] of store) {
			if (item.userId === userId) store.delete(key);
		}
	}
}
