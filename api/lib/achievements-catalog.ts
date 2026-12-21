// ADR-002, catalog version 1. A change to an id, a rule or the points needs a
// new version: the stored unlocks keep the version that awarded them.
export const CATALOG_VERSION = 1;

export const EVENT_TYPES = [
	"app_opened",
	"filter_used",
	"place_opened",
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export type Rule =
	| { kind: "event"; event: EventType }
	| { kind: "days"; min: number }
	| { kind: "suggestions"; min: number }
	| { kind: "placeType"; type: string; min: number };

export type Achievement = {
	id: string;
	points: number;
	// A private achievement shows only on the own profile and never counts
	// in the ranking. The aid achievements are private because they can tell
	// who looks for food, shelter or health care.
	public: boolean;
	rule: Rule;
};

export const ACHIEVEMENTS: readonly Achievement[] = [
	{
		id: "welcome",
		points: 10,
		public: true,
		rule: { kind: "event", event: "app_opened" },
	},
	{
		id: "guide",
		points: 10,
		public: true,
		rule: { kind: "event", event: "filter_used" },
	},
	{ id: "regular", points: 10, public: true, rule: { kind: "days", min: 3 } },
	{
		id: "committed",
		points: 25,
		public: true,
		rule: { kind: "days", min: 7 },
	},
	{
		id: "partner",
		points: 50,
		public: true,
		rule: { kind: "days", min: 30 },
	},
	{
		id: "street_angel",
		points: 25,
		public: true,
		rule: { kind: "suggestions", min: 1 },
	},
	{
		id: "mapper",
		points: 50,
		public: true,
		rule: { kind: "suggestions", min: 3 },
	},
	{
		id: "meal_donor",
		points: 0,
		public: false,
		rule: { kind: "placeType", type: "community-kitchen", min: 1 },
	},
	{
		id: "shelter_builder",
		points: 0,
		public: false,
		rule: { kind: "placeType", type: "shelter", min: 1 },
	},
	{
		id: "first_aid",
		points: 0,
		public: false,
		rule: { kind: "placeType", type: "hospital", min: 1 },
	},
];

export type Progress = {
	event?: EventType;
	usageDays: number;
	approvedSuggestions: number;
	placesOfType: Record<string, number>;
};

export function earned(achievement: Achievement, progress: Progress): boolean {
	const { rule } = achievement;
	switch (rule.kind) {
		case "event":
			return progress.event === rule.event;
		case "days":
			return progress.usageDays >= rule.min;
		case "suggestions":
			return progress.approvedSuggestions >= rule.min;
		case "placeType":
			return (progress.placesOfType[rule.type] ?? 0) >= rule.min;
	}
}

export function publicPoints(ids: Iterable<string>): number {
	const unlocked = new Set(ids);
	return ACHIEVEMENTS.filter(
		(achievement) => achievement.public && unlocked.has(achievement.id),
	).reduce((sum, achievement) => sum + achievement.points, 0);
}
