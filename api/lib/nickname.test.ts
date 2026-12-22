import { describe, expect, it } from "vitest";
import { NICKNAME_LISTS, checkNickname, nicknameKey } from "./nickname.js";

describe("checkNickname", () => {
	it("keeps the NFKC form and gives a lower case key without accents", () => {
		expect(checkNickname("  Ｊｏãｏ_Silva ")).toEqual({
			ok: true,
			nickname: "João_Silva",
			key: "joao_silva",
		});
	});

	it("counts characters, not UTF-16 units, after NFKC", () => {
		expect(checkNickname("Ana")).toMatchObject({ ok: true });
		expect(checkNickname("An")).toEqual({
			ok: false,
			code: "nickname_invalid",
		});
		expect(checkNickname("a".repeat(20))).toMatchObject({ ok: true });
		expect(checkNickname("a".repeat(21))).toMatchObject({
			code: "nickname_invalid",
		});
		// NFKC turns the ligature into 2 letters: "ﬁ" + 19 = 21.
		expect(checkNickname(`ﬁ${"a".repeat(19)}`)).toMatchObject({
			code: "nickname_invalid",
		});
	});

	it.each([
		["a Cyrillic letter that looks Latin", "Аna"],
		["a dotless i that looks like i", "Admın"],
		["a Latin letter that is not a to z under its accents", "Łukasz"],
		["a mark that no letter takes", "Ana\u0301\u0301"],
		["an emoji", "Ana😀"],
		["2 separators together", "Ana__Maria"],
		["a separator at the end", "Ana_"],
		["a separator at the start", ".Ana"],
		["an e-mail sign", "ana@site"],
		["a tab", "Ana\tMaria"],
		["a zero-width space", "Ana\u200bMaria"],
		["digits only", "12345"],
		["more than 4 digits, as a phone number", "ana11987"],
		["more than 6 runs of 1 letter", "aabbccddeeffgg"],
		["a number", 123],
		["no text", undefined],
		["a very long text", "a".repeat(81)],
	])("refuses %s", (_case, input) => {
		expect(checkNickname(input)).toEqual({
			ok: false,
			code: "nickname_invalid",
		});
	});

	it.each([
		"Admin",
		"a.d.m.i.n",
		"Suporte_CC",
		"Community_Cares",
		"CommunityCares",
		"Moderador",
		"root",
		"Roooot",
		"sisteeema",
		"ro2ot",
		"sist2ema",
		"ad2min",
		"su2porte",
		"moder2ador",
		"st2aff",
		"community2cares",
		"Anônimo",
	])("refuses the staff or system name %s", (input) => {
		expect(checkNickname(input)).toEqual({
			ok: false,
			code: "nickname_not_allowed",
		});
	});

	it.each([
		"fuckboy",
		"F.u-c_k",
		"fuuuck",
		"sh1t",
		"Caralhooo",
		"PORRA_loka",
		"filho.da.puta",
		"pqp",
		"cu_de_ferro",
		"Viado",
		"nazi",
		"n.a.z.i",
		"c.u",
		"c_u",
		"cuu",
		"p.u.t.a",
		"puuuta",
		"pu7a",
		"p.i.c.a",
		"Ana.c.u",
		"pu_ta",
		"c.u_Rei",
		"Ana_pu.ta",
		"pu.ta_Rei",
		"na.zi_Ana",
		"pi.ca_Rei",
		"as.s_Rei",
		"ra.pe_Ana",
		"se.x_Ana",
		"pu2ta_Ana",
		"Ana_p0.rra",
		"por2ra",
		"f2uck",
		"fu1ck",
		"p0r1ra",
		"8itch",
		"caral2ho",
		"me2rda",
		"buc2eta",
		"po2rra_Ana",
		"f8uck_Ana",
		"naz2ista",
		"puuussy",
		"faaaggot",
		"fu.uuck",
		"fuu2uck",
		"Ana_pu.uta",
		"asss_Rei",
		"xxx",
		"XXX",
		"x.x.x",
		"x2xx",
		"xxxxx",
		"Ana_xxx",
		"xxx.Rei",
	])("refuses the offensive nickname %s", (input) => {
		expect(checkNickname(input)).toEqual({
			ok: false,
			code: "nickname_not_allowed",
		});
	});

	it.each([
		"computador",
		"Cuidado",
		"therapist",
		"desviado",
		"Picanha",
		"Swanky",
		"Nazir",
		"Bass_Player",
		"Ana Maria",
		"joao.silva",
		"Maria-2026",
		"as_flores",
		"Assessor",
		"Ana_C_Lima",
		"Ana_L_Silva",
		"Ana.L.Souza",
		"Rota_Azul",
		"Paula_Cunha",
		"Maria_Puerta",
		"Ana_Tita",
		"Lucas_Pereira",
		"Caio_2008",
		"Pedro99",
		"Lia_1990",
		"Root_Ana",
		"Team_Rocket",
		"Porão",
		"Niger_Rio",
		"Isabella_Vanessa",
		"Rot",
		"Maxxx",
		"Alex_Xavier",
		"Ana_xx",
		"XX_Pedro",
	])("accepts the normal nickname %s", (input) => {
		expect(checkNickname(input)).toMatchObject({ ok: true });
	});
});

describe("nicknameKey", () => {
	it("gives the key of checkNickname, also for a blocked nickname", () => {
		expect(nicknameKey(" ＡＮＡ ")).toBe("ana");
		expect(nicknameKey("João")).toBe(nicknameKey("joao"));
		expect(nicknameKey("Fuckboy")).toBe("fuckboy");
	});
});

// The Secure gate found the bypasses one spelling at a time. This test
// builds every 1-step hidden spelling of every list word: a separator or a
// digit inside it, a letter written 3 times, a lookalike digit, or 1 letter
// per word. Each must be refused, alone and next to another word.
describe("checkNickname against hidden spellings", () => {
	const lookalike: Record<string, string> = {
		o: "0",
		i: "1",
		e: "3",
		a: "4",
		s: "5",
		t: "7",
		b: "8",
		g: "9",
		z: "2",
	};
	function hidden(word: string): string[] {
		const out = new Set([word, word.toUpperCase()]);
		for (let at = 1; at < word.length; at++) {
			for (const mark of [".", "_", "-", " ", "1", "2", "6", "8", "9"]) {
				out.add(word.slice(0, at) + mark + word.slice(at));
			}
		}
		for (let at = 0; at < word.length; at++) {
			out.add(
				word.slice(0, at) + word[at].repeat(3) + word.slice(at + 1),
			);
			const digit = lookalike[word[at]];
			if (digit) out.add(word.slice(0, at) + digit + word.slice(at + 1));
		}
		out.add(word.split("").join("."));
		return [...out];
	}

	it.each(Object.entries(NICKNAME_LISTS))(
		"refuses every hidden %s word",
		(list, words) => {
			const accepted: string[] = [];
			for (const word of words) {
				for (const spelling of hidden(word)) {
					const nicknames =
						list === "RESERVED_WHOLE"
							? [spelling]
							: [spelling, `Ana_${spelling}`, `${spelling}.Rei`];
					for (const nickname of nicknames) {
						const result = checkNickname(nickname);
						if (result.ok) accepted.push(nickname);
					}
				}
			}
			expect(accepted).toEqual([]);
		},
	);
});
