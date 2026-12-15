import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { loadSecrets } from "./bootstrap.js";

/**
 * `prisma migrate deploy` reads DATABASE_URL when it starts. In production that
 * value comes from Secret Manager, and the Render environment holds a
 * placeholder only for the build. The load must finish before the spawn, and
 * the child process inherits the filled `process.env`.
 */
if (process.env.NODE_ENV === "production") {
	await loadSecrets();
}

// The Prisma CLI runs without `npx`, which resolves the package again on
// every boot of the free instance.
const prismaCli = createRequire(import.meta.url).resolve("prisma/build/index.js");

const result = spawnSync(process.execPath, [prismaCli, "migrate", "deploy"], {
	stdio: "inherit",
	env: process.env,
});

if (result.error) {
	throw result.error;
}

if (result.status !== 0) {
	throw new Error(`prisma migrate deploy exited with code ${result.status}`);
}
