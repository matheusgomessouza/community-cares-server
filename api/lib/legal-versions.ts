// The mobile and website sign-ins show the 18+ text of 1 of these versions. A
// new text gets a new version here, so each stored confirmation names the text
// that the person saw (ADR-002).
export const ADULT_TEXT_VERSIONS: ReadonlySet<string> = new Set(["2026-12-19"]);

export function isAdultConfirmation(confirmed: unknown, version: unknown) {
	return (
		confirmed === true &&
		typeof version === "string" &&
		ADULT_TEXT_VERSIONS.has(version)
	);
}

// The ranking opt-in shows the consent text of 1 of these versions (SOT
// projects/community-cares/legal/consentimento-ranking.md). A new text gets a
// new version here, so each stored consent names the text that the person saw
// (ADR-002).
export const RANKING_TEXT_VERSIONS: ReadonlySet<string> = new Set([
	"2026-12-22",
]);
