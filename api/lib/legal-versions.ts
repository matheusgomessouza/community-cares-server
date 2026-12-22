// The mobile sign-in shows the 18+ text of 1 of these versions. A new text
// gets a new version here, so each stored confirmation names the text that
// the person saw (ADR-002).
export const ADULT_TEXT_VERSIONS: ReadonlySet<string> = new Set(["2026-12-19"]);

export function isAdultConfirmation(confirmed: unknown, version: unknown) {
	return (
		confirmed === true &&
		typeof version === "string" &&
		ADULT_TEXT_VERSIONS.has(version)
	);
}

// The ranking opt-in shows a privacy text that waits for the owner OK
// (ADR-002). While this set is empty, the server refuses every ranking
// consent, so no user can join the ranking before the text exists.
export const RANKING_TEXT_VERSIONS: ReadonlySet<string> = new Set<string>();
