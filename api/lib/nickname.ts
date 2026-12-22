// ADR-002 nickname rules. The nickname is the only free text that the
// ranking shows to other users, so the rules keep it short, in the letters
// a to z with or without accents, and away from personal data, staff names
// and offensive words.
export const NICKNAME_MIN = 3;
export const NICKNAME_MAX = 20;
// A phone number or a CPF needs more digits than this.
export const NICKNAME_MAX_DIGITS = 4;

export type NicknameCheck =
	| { ok: true; nickname: string; key: string }
	| { ok: false; code: "nickname_invalid" | "nickname_not_allowed" };

// Words of letters or digits with 1 separator between 2 words, checked
// without the accents. Each letter must be a to z under its accents, so
// "João" passes, but a Cyrillic "а" or a dotless "ı" does not: they look
// like "a" and "i" and would get past the word lists and the unique key.
const SHAPE = /^[a-z0-9]+(?:[ ._-][a-z0-9]+)*$/i;
const LETTER = /[a-z]/i;

// Staff and system names: a user must not look like the team.
const RESERVED_PARTS = [
	"admin",
	"moderador",
	"moderator",
	"moderacao",
	"suporte",
	"support",
	"oficial",
	"official",
	"communitycares",
	"comunitycares",
	"staff",
];
const RESERVED_WHOLE = [
	"root",
	"system",
	"sistema",
	"null",
	"undefined",
	"anonymous",
	"anonimo",
	"anonima",
	"deleted",
	"removido",
	"removida",
	"usuario",
	"usuaria",
	"user",
	"equipe",
	"team",
];

// Matched inside the nickname. Each word is long enough that a normal word
// rarely contains it.
const OFFENSIVE_PARTS = [
	// English
	"fuck",
	"shit",
	"bitch",
	"cunt",
	"pussy",
	"whore",
	"slut",
	"nigger",
	"nigga",
	"faggot",
	"retard",
	"nazista",
	"hitler",
	"porn",
	"penis",
	"vagina",
	"asshole",
	"bastard",
	"motherf",
	"jerkoff",
	"wanker",
	"twat",
	"tranny",
	"pedophil",
	"dildo",
	"blowjob",
	// Portuguese (Brazil)
	"porra",
	"caralh",
	"buceta",
	"boceta",
	"xoxota",
	"xereca",
	"piroca",
	"punheta",
	"siririca",
	"boquete",
	"foder",
	"fodase",
	"fodid",
	"foda",
	"putinha",
	"putaria",
	"filhodaputa",
	"filhadaputa",
	"merda",
	"bosta",
	"cuzao",
	"arrombad",
	"viadinho",
	"otario",
	"babaca",
	"vagabund",
	"vadia",
	"retardad",
	"estupr",
	"pedofil",
	"traveco",
	"sapatao",
	"crioulo",
	"corno",
];
// Matched only as a whole word: inside other words they are common, as
// "puta" in "computador", "cu" in "cuidado" or "rapist" in "therapist".
const OFFENSIVE_WORDS = [
	"ass",
	"dick",
	"cock",
	"fag",
	"cum",
	"tit",
	"tits",
	"anal",
	"rape",
	"rapist",
	"nazi",
	"wank",
	"sex",
	"xxx",
	"puta",
	"puto",
	"viado",
	"bicha",
	"cu",
	"cus",
	"pau",
	"rola",
	"pica",
	"fdp",
	"vsf",
	"pqp",
	"tnc",
	"krl",
];

const LOOKALIKE_DIGITS: Record<string, string> = {
	"0": "o",
	"1": "i",
	"3": "e",
	"4": "a",
	"5": "s",
	"7": "t",
};

function withoutAccents(text: string): string {
	return text.normalize("NFD").replace(/\p{M}/gu, "");
}

const squash = (text: string) => text.replace(/(.)\1+/g, "$1");
const withLetters = (text: string) =>
	text.replace(/[0-9]/g, (digit) => LOOKALIKE_DIGITS[digit] ?? digit);

// Every word of the key and every join of words that stand next to each
// other, read with and without the lookalike digits. A separator or a digit
// can split a word anywhere: "p.u.t.a", "Ana_pu.ta" and "pu2ta_Ana" all hold
// "puta". A key has at most 11 words, so there are at most 66 joins.
function wordJoins(key: string): Set<string> {
	const found = new Set<string>();
	for (const text of [key, withLetters(key)]) {
		const parts = text.split(/[^a-z]+/).filter(Boolean);
		for (let start = 0; start < parts.length; start++) {
			let joined = "";
			for (let end = start; end < parts.length; end++) {
				joined += parts[end];
				found.add(joined);
			}
		}
	}
	return found;
}

// "F.u-c_k", "sh1t" and "fuuuck" must meet the same word as "fuck", and
// "c.u" and "puuuta" the same whole word as "cu" and "puta". A whole word
// is compared as written and with its repeated letters squashed, but the
// list word is not squashed: "as" must not meet "ass".
function blocked(key: string): boolean {
	const joined = withLetters(key).replace(/[ ._-]/g, "");
	const squashed = squash(joined);
	const contains = (part: string) =>
		joined.includes(part) || squashed.includes(part);
	const isWord = (text: string) =>
		OFFENSIVE_WORDS.includes(text) ||
		OFFENSIVE_WORDS.includes(squash(text));

	if (
		RESERVED_WHOLE.some(
			(name) => joined === name || squashed === squash(name),
		)
	) {
		return true;
	}
	if (RESERVED_PARTS.some(contains)) return true;
	if (OFFENSIVE_PARTS.some(contains)) return true;
	return [...wordJoins(key)].some(isWord);
}

// The unique key of a nickname: NFKC, no outer spaces, no accents, lower
// case. "Joao" and "João" get 1 key, so a user cannot copy the nickname of
// another user with an accent. The admin reset finds a nickname by key.
export function nicknameKey(nickname: string): string {
	return withoutAccents(nickname.normalize("NFKC").trim()).toLowerCase();
}

export function checkNickname(input: unknown): NicknameCheck {
	// A longer input cannot become a valid nickname, and the limit keeps
	// the normalization cheap.
	if (typeof input !== "string" || input.length > 4 * NICKNAME_MAX) {
		return { ok: false, code: "nickname_invalid" };
	}
	const nickname = input.normalize("NFKC").trim();
	const base = withoutAccents(nickname);
	const length = [...nickname].length;
	if (
		length < NICKNAME_MIN ||
		length > NICKNAME_MAX ||
		// A mark that NFKC cannot join to its letter stays apart: the
		// stacked marks of "zalgo" text.
		/\p{M}/u.test(nickname) ||
		!SHAPE.test(base) ||
		!LETTER.test(base) ||
		(base.match(/[0-9]/g)?.length ?? 0) > NICKNAME_MAX_DIGITS
	) {
		return { ok: false, code: "nickname_invalid" };
	}

	const key = nicknameKey(nickname);
	if (blocked(key)) return { ok: false, code: "nickname_not_allowed" };
	return { ok: true, nickname, key };
}
