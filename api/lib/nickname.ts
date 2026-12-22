// ADR-002 nickname rules. The nickname is the only free text that the
// ranking shows to other users, so the rules keep it short, in Latin
// letters, and away from personal data, staff names and offensive words.
export const NICKNAME_MIN = 3;
export const NICKNAME_MAX = 20;
// A phone number or a CPF needs more digits than this.
export const NICKNAME_MAX_DIGITS = 4;

export type NicknameCheck =
	| { ok: true; nickname: string; key: string }
	| { ok: false; code: "nickname_invalid" | "nickname_not_allowed" };

// Words of Latin letters or digits with 1 separator between 2 words. Latin
// only: a Cyrillic "а" looks like a Latin "a" and would copy a nickname that
// the unique key cannot see.
const SHAPE = /^[\p{Script=Latin}0-9]+(?:[ ._-][\p{Script=Latin}0-9]+)*$/u;
const LETTER = /\p{Script=Latin}/u;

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

// "F.u-c_k", "sh1t" and "fuuuck" must meet the same word as "fuck".
function blocked(key: string): boolean {
	const plain = withoutAccents(key);
	const joined = plain
		.replace(/[0-9]/g, (digit) => LOOKALIKE_DIGITS[digit] ?? digit)
		.replace(/[ ._-]/g, "");
	const squashed = joined.replace(/(.)\1+/g, "$1");
	const contains = (part: string) =>
		joined.includes(part) || squashed.includes(part);

	if (RESERVED_WHOLE.includes(joined)) return true;
	if (RESERVED_PARTS.some(contains)) return true;
	if (OFFENSIVE_PARTS.some(contains)) return true;

	const words = plain.split(/[^\p{L}]+/u).filter(Boolean);
	return words.some((word) => OFFENSIVE_WORDS.includes(word));
}

// The unique key of a nickname: NFKC, no outer spaces, lower case. The
// admin reset finds a nickname with the same key.
export function nicknameKey(nickname: string): string {
	return nickname.normalize("NFKC").trim().toLowerCase();
}

export function checkNickname(input: unknown): NicknameCheck {
	// A longer input cannot become a valid nickname, and the limit keeps
	// the normalization cheap.
	if (typeof input !== "string" || input.length > 4 * NICKNAME_MAX) {
		return { ok: false, code: "nickname_invalid" };
	}
	const nickname = input.normalize("NFKC").trim();
	const length = [...nickname].length;
	if (
		length < NICKNAME_MIN ||
		length > NICKNAME_MAX ||
		!SHAPE.test(nickname) ||
		!LETTER.test(nickname) ||
		(nickname.match(/[0-9]/g)?.length ?? 0) > NICKNAME_MAX_DIGITS
	) {
		return { ok: false, code: "nickname_invalid" };
	}

	const key = nickname.toLowerCase();
	if (blocked(key)) return { ok: false, code: "nickname_not_allowed" };
	return { ok: true, nickname, key };
}
