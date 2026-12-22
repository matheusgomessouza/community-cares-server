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
// "anal" is not in the list: the parts "Ana" and "L" of a real name such as
// "Ana_L_Silva" join into that whole word (owner decision, 2026-12-22).
const OFFENSIVE_WORDS = [
	"ass",
	"dick",
	"cock",
	"fag",
	"cum",
	"tit",
	"tits",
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

// The tests build the hidden spellings of every list word from these.
export const NICKNAME_LISTS = {
	RESERVED_PARTS,
	RESERVED_WHOLE,
	OFFENSIVE_PARTS,
	OFFENSIVE_WORDS,
} as const;

// The letter that each digit can stand for in a nickname.
const DIGIT_LETTERS: Record<string, string> = {
	"0": "o",
	"1": "i",
	"2": "z",
	"3": "e",
	"4": "a",
	"5": "s",
	"6": "g",
	"7": "t",
	"8": "b",
	"9": "g",
};

function withoutAccents(text: string): string {
	return text.normalize("NFD").replace(/\p{M}/gu, "");
}

// A run of 1 letter ("uuu" in "puuussy", also "u.uu" across a separator)
// can stand for 1 or 2 letters of a list word. Each run doubles the
// readings, so the letters of a nickname have at most 6 runs.
export const NICKNAME_MAX_RUNS = 6;
const RUNS = /([a-z])\1+/g;

// A letter of a reading, and whether a word starts at it.
type Letter = { char: string; start: boolean };

// A list word with a run of 3 letters ("xxx") needs a reading with 3 of that
// letter. Only these letters get the third choice, so the readings stay few.
const TRIPLE_LETTERS = new Set(
	Object.values(NICKNAME_LISTS).flatMap((words) =>
		words.flatMap((word) =>
			[...word.matchAll(/([a-z])\1\1/g)].map((match) => match[1]),
		),
	),
);

// Each digit of the key can stand for a letter ("p0rra") or split a word
// ("por2ra", "fu1ck"), and each run stands for 1 or 2 letters, or 3 for a
// letter of TRIPLE_LETTERS. The key has at most 4 digits and 6 runs, so the
// digits add at most 4 runs.
function readings(key: string): Letter[][] {
	let texts = [""];
	for (const char of key) {
		const letter = DIGIT_LETTERS[char];
		texts = letter
			? texts.flatMap((text) => [text + letter, `${text}.`])
			: texts.map((text) => text + char);
	}
	return texts.flatMap((text) => {
		const letters: Letter[] = [];
		[...text].forEach((char, index) => {
			if (!/[a-z]/.test(char)) return;
			letters.push({ char, start: !/[a-z]/.test(text[index - 1] ?? "") });
		});
		let forms: Letter[][] = [[]];
		for (let index = 0; index < letters.length; ) {
			let end = index + 1;
			while (
				end < letters.length &&
				letters[end].char === letters[index].char
			)
				end++;
			const run = letters.slice(index, end);
			const { char } = run[0];
			// The last copy in a choice stands for the rest of the run, so a word
			// starts at it if a word starts at any of those copies.
			const startsIn = (from: number) =>
				run.slice(from).some((letter) => letter.start);
			const first = { char, start: run[0].start };
			const choices: Letter[][] = [[first]];
			if (run.length > 1) {
				choices.push([first, { char, start: startsIn(1) }]);
			}
			if (run.length > 2 && TRIPLE_LETTERS.has(char)) {
				choices.push([
					first,
					{ char, start: run[1].start },
					{ char, start: startsIn(2) },
				]);
			}
			forms = forms.flatMap((form) =>
				choices.map((choice) => [...form, ...choice]),
			);
			index = end;
		}
		return forms;
	});
}

/**
 * Every list checks every reading of the key, so a separator, a digit or a
 * repeated letter cannot hide a word: "F.u-c_k", "f2uck", "puuussy",
 * "fu.uuck", "Ana_pu.ta" and "ro2ot" all meet their list word.
 * - A staff name or an offensive part must not occur in the letters.
 * - A reserved whole name must not be all the letters.
 * - A whole word must not fill the letters from a word start to a word end,
 *   so "Ana_pu.ta" holds "puta", but "computador" does not.
 */
function blocked(key: string): boolean {
	for (const reading of readings(key)) {
		const letters = reading.map((letter) => letter.char).join("");
		const edge = (at: number) =>
			at === 0 || at === letters.length || reading[at].start;
		if (RESERVED_WHOLE.includes(letters)) return true;
		if (RESERVED_PARTS.some((part) => letters.includes(part))) return true;
		if (OFFENSIVE_PARTS.some((part) => letters.includes(part))) return true;
		for (const word of OFFENSIVE_WORDS) {
			for (
				let at = letters.indexOf(word);
				at !== -1;
				at = letters.indexOf(word, at + 1)
			) {
				if (edge(at) && edge(at + word.length)) return true;
			}
		}
	}
	return false;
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
		(base.match(/[0-9]/g)?.length ?? 0) > NICKNAME_MAX_DIGITS ||
		(base
			.toLowerCase()
			.replace(/[^a-z]/g, "")
			.match(RUNS)?.length ?? 0) > NICKNAME_MAX_RUNS
	) {
		return { ok: false, code: "nickname_invalid" };
	}

	const key = nicknameKey(nickname);
	if (blocked(key)) return { ok: false, code: "nickname_not_allowed" };
	return { ok: true, nickname, key };
}
