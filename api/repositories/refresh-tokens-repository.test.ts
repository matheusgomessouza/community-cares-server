import * as jose from "jose";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Row = {
	tokenHash: string;
	subject: string | null;
	expiresAt: Date;
	userId: string | null;
};
type Where = {
	tokenHash?: string | { not?: string; in?: string[] };
	subject?: string;
	expiresAt?: { gt?: Date; lte?: Date };
};
type Order = Partial<Record<"expiresAt" | "tokenHash", "asc" | "desc">>;
type FindMany = {
	where: Where;
	orderBy?: Order | Order[];
	skip?: number;
};

// The fake applies the same filters as Postgres for the calls that the
// repository makes. refresh-tokens-repository.db.test.ts runs them on a real
// database.
const hoisted = vi.hoisted(() => {
	const rows = new Map<string, Row>();
	const hashMatches = (hash: string, filter: Where["tokenHash"]) => {
		if (filter === undefined) return true;
		if (typeof filter === "string") return hash === filter;
		return (
			(filter.not === undefined || hash !== filter.not) &&
			(filter.in === undefined || filter.in.includes(hash))
		);
	};
	const matches = (row: Row, where: Where) =>
		hashMatches(row.tokenHash, where.tokenHash) &&
		(where.subject === undefined || row.subject === where.subject) &&
		(where.expiresAt?.gt === undefined ||
			row.expiresAt > where.expiresAt.gt) &&
		(where.expiresAt?.lte === undefined ||
			row.expiresAt <= where.expiresAt.lte);
	const refreshToken = {
		create: vi.fn(async ({ data }: { data: Row }) => {
			rows.set(data.tokenHash, { ...data });
			return data;
		}),
		deleteMany: vi.fn(async ({ where }: { where: Where }) => {
			let count = 0;
			for (const [key, row] of rows) {
				if (matches(row, where)) {
					rows.delete(key);
					count++;
				}
			}
			return { count };
		}),
		findUnique: vi.fn(
			async ({ where }: { where: { tokenHash: string } }) =>
				rows.get(where.tokenHash) ?? null,
		),
		findMany: vi.fn(async ({ where, orderBy = [], skip = 0 }: FindMany) => {
			const found = [...rows.values()].filter((row) =>
				matches(row, where),
			);
			found.sort((a, b) => {
				for (const order of [orderBy].flat()) {
					const [key, direction] = Object.entries(order)[0] as [
						"expiresAt" | "tokenHash",
						"asc" | "desc",
					];
					const diff = a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0;
					if (diff !== 0) return direction === "asc" ? diff : -diff;
				}
				return 0;
			});
			return found.slice(skip);
		}),
	};
	const executeRaw = vi.fn(async () => 1);
	return { rows, refreshToken, executeRaw };
});

vi.mock("@prisma/client", () => ({
	PrismaClient: class {
		refreshToken = hoisted.refreshToken;
		$transaction = async (run: (tx: object) => Promise<unknown>) =>
			run({
				refreshToken: hoisted.refreshToken,
				$executeRaw: hoisted.executeRaw,
			});
	},
}));

import {
	RefreshTokensRepository,
	hashRefreshToken,
} from "./refresh-tokens-repository.js";

const secret = new TextEncoder().encode("refresh-store-test-secret");

async function token(sub: string, expiresIn = "30d") {
	return new jose.SignJWT({ sub })
		.setProtectedHeader({ alg: "HS256", typ: "refresh+jwt" })
		.setJti(crypto.randomUUID())
		.setIssuedAt()
		.setExpirationTime(expiresIn)
		.sign(secret);
}

beforeEach(() => {
	hoisted.rows.clear();
	vi.clearAllMocks();
});

afterEach(() => {
	vi.useRealTimers();
});

describe("RefreshTokensRepository", () => {
	it("stores the SHA-256 of the token and never the token", async () => {
		const repo = new RefreshTokensRepository();
		const refresh = await token("github:1");

		await repo.save(refresh, "github:1");

		const [row] = [...hoisted.rows.values()];
		expect(row.tokenHash).toBe(hashRefreshToken(refresh));
		expect(row.tokenHash).toMatch(/^[0-9a-f]{64}$/);
		expect(JSON.stringify(row)).not.toContain(refresh);
		expect(row.subject).toBe("github:1");
	});

	it("keeps a saved token valid until its exp", async () => {
		vi.useFakeTimers({ now: new Date("2026-12-10T12:00:00Z") });
		const repo = new RefreshTokensRepository();
		const refresh = await token("user-a");

		await repo.save(refresh, "user-a");

		// The old store compared exp in seconds with Date.now() in
		// milliseconds, so this read gave true.
		expect(await repo.isRevoked(refresh)).toBe(false);
		vi.setSystemTime(new Date("2027-01-08T12:00:00Z"));
		expect(await repo.isRevoked(refresh)).toBe(false);
		vi.setSystemTime(new Date("2027-01-09T12:00:01Z"));
		expect(await repo.isRevoked(refresh)).toBe(true);
	});

	it("gives a saved token to 1 refresh only, under the lock of the subject", async () => {
		const repo = new RefreshTokensRepository();
		const refresh = await token("user-a");
		const next = await token("user-a");
		await repo.save(refresh, "user-a");

		expect(await repo.rotate(refresh, next, "user-a")).toEqual({
			accountId: null,
		});
		expect(
			await repo.rotate(refresh, await token("user-a"), "user-a"),
		).toBeNull();
		expect(await repo.isRevoked(refresh)).toBe(true);
		expect(await repo.isRevoked(next)).toBe(false);
		expect(
			await repo.rotate("unknown", await token("user-a"), "user-a"),
		).toBeNull();
		// 1 lock for the save and 1 for each of the 3 rotations.
		expect(hoisted.executeRaw).toHaveBeenCalledTimes(4);
		expect(hoisted.rows.size).toBe(1);
	});

	it("gives the new session the account of the old one", async () => {
		const repo = new RefreshTokensRepository();
		const refresh = await token("github:42");
		const next = await token("github:42");
		await repo.save(refresh, "github:42", "account-42");

		expect(await repo.rotate(refresh, next, "github:42")).toEqual({
			accountId: "account-42",
		});
		expect(hoisted.rows.get(hashRefreshToken(next))).toMatchObject({
			subject: "github:42",
			userId: "account-42",
		});
	});

	it("refuses a token that is stored for another subject", async () => {
		const repo = new RefreshTokensRepository();
		const refresh = await token("github:42");
		await repo.save(refresh, "github:42");

		expect(
			await repo.rotate(refresh, await token("github:7"), "github:7"),
		).toBeNull();
		expect(await repo.isRevoked(refresh)).toBe(false);
	});

	it("lists the sessions of 1 subject without the token", async () => {
		const repo = new RefreshTokensRepository();
		const mine = await token("github:42");
		await repo.save(mine, "github:42", "account-42");
		await repo.save(await token("github:7"), "github:7");

		const sessions = await repo.listForSubject("github:42");

		expect(sessions.map((row) => row.tokenHash)).toEqual([
			hashRefreshToken(mine),
		]);
		expect(JSON.stringify(sessions)).not.toContain(mine);
	});

	it("keeps the 10 sessions of a subject that expire last", async () => {
		const repo = new RefreshTokensRepository();
		const oldest = await token("github:42", "20d");
		await repo.save(oldest, "github:42");
		for (let day = 21; day <= 29; day++) {
			await repo.save(await token("github:42", `${day}d`), "github:42");
		}
		await repo.save(await token("github:7", "1d"), "github:7");
		const latest = await token("github:42", "30d");

		await repo.save(latest, "github:42");

		const sessions = await repo.listForSubject("github:42");
		expect(sessions).toHaveLength(10);
		expect(sessions.map((row) => row.tokenHash)).not.toContain(
			hashRefreshToken(oldest),
		);
		expect(await repo.isRevoked(latest)).toBe(false);
		expect(await repo.listForSubject("github:7")).toHaveLength(1);
	});

	it("never ends the session that the sign-in creates", async () => {
		const repo = new RefreshTokensRepository();
		for (let i = 0; i < 10; i++) {
			await repo.save(await token("github:42", "40d"), "github:42");
		}
		const signIn = await token("github:42", "30d");

		await repo.save(signIn, "github:42");

		expect(await repo.listForSubject("github:42")).toHaveLength(10);
		expect(await repo.isRevoked(signIn)).toBe(false);
	});

	it("does not give an expired token to a refresh", async () => {
		vi.useFakeTimers({ now: new Date("2026-12-10T12:00:00Z") });
		const repo = new RefreshTokensRepository();
		const refresh = await token("user-a", "1h");
		await repo.save(refresh, "user-a");

		vi.setSystemTime(new Date("2026-12-10T13:00:01Z"));

		expect(
			await repo.rotate(refresh, await token("user-a"), "user-a"),
		).toBeNull();
		expect(hoisted.refreshToken.create).toHaveBeenCalledTimes(1);
	});

	it("does not store a token without exp", async () => {
		const repo = new RefreshTokensRepository();
		const noExp = await new jose.SignJWT({ sub: "user-a" })
			.setProtectedHeader({ alg: "HS256", typ: "refresh+jwt" })
			.sign(secret);

		await repo.save(noExp, "user-a");
		await repo.save("not-a-jwt", "user-a");

		expect(hoisted.refreshToken.create).not.toHaveBeenCalled();
		expect(
			await repo.rotate(noExp, await token("user-a"), "user-a"),
		).toBeNull();
	});

	it("keeps the old session when the new token has no exp", async () => {
		const repo = new RefreshTokensRepository();
		const refresh = await token("user-a");
		await repo.save(refresh, "user-a");
		const noExp = await new jose.SignJWT({ sub: "user-a" })
			.setProtectedHeader({ alg: "HS256", typ: "refresh+jwt" })
			.sign(secret);

		expect(await repo.rotate(refresh, noExp, "user-a")).toBeNull();
		expect(await repo.isRevoked(refresh)).toBe(false);
	});

	it("does not store a token that logout sends", async () => {
		const repo = new RefreshTokensRepository();

		await repo.revoke("x".repeat(100_000));

		expect(hoisted.refreshToken.create).not.toHaveBeenCalled();
		expect(hoisted.rows.size).toBe(0);
		expect(await repo.isRevoked("x".repeat(100_000))).toBe(true);
	});

	it("revokes a saved token", async () => {
		const repo = new RefreshTokensRepository();
		const refresh = await token("user-b");
		await repo.save(refresh, "user-b");

		await repo.revoke(refresh);

		expect(await repo.isRevoked(refresh)).toBe(true);
	});

	it("revokes every token of 1 user and keeps the others", async () => {
		const repo = new RefreshTokensRepository();
		const first = await token("user-c");
		const second = await token("user-c", "29d");
		const other = await token("user-d");
		await repo.save(first, "user-c");
		await repo.save(second, "user-c");
		await repo.save(other, "user-d");

		await repo.revokeAllForUser("user-c");

		expect(await repo.isRevoked(first)).toBe(true);
		expect(await repo.isRevoked(second)).toBe(true);
		expect(await repo.isRevoked(other)).toBe(false);
	});

	it("removes expired tokens when it saves a new one", async () => {
		vi.useFakeTimers({ now: new Date("2026-12-10T12:00:00Z") });
		const repo = new RefreshTokensRepository();
		const old = await token("user-e", "1m");
		await repo.save(old, "user-e");
		vi.setSystemTime(new Date("2026-12-10T12:02:00Z"));

		await repo.save(await token("user-f"), "user-f");

		expect(hoisted.rows.has(hashRefreshToken(old))).toBe(false);
		expect(hoisted.rows.size).toBe(1);
	});
});
