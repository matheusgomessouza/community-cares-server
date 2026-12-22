import { describe, expect, it } from "vitest";
import { checkNickname, nicknameKey } from "./nickname.js";

describe("checkNickname", () => {
	it("keeps the NFKC form and gives a lower case key", () => {
		expect(checkNickname("  Ｊｏãｏ_Silva ")).toEqual({
			ok: true,
			nickname: "João_Silva",
			key: "joão_silva",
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
		// U+1DF00 is 1 Latin letter in 2 UTF-16 units: 20 characters.
		expect(checkNickname(`${"a".repeat(19)}\u{1DF00}`)).toMatchObject({
			ok: true,
		});
		// NFKC turns the ligature into 2 letters: "ﬁ" + 19 = 21.
		expect(checkNickname(`ﬁ${"a".repeat(19)}`)).toMatchObject({
			code: "nickname_invalid",
		});
	});

	it.each([
		["a Cyrillic letter that looks Latin", "Аna"],
		["an emoji", "Ana😀"],
		["2 separators together", "Ana__Maria"],
		["a separator at the end", "Ana_"],
		["a separator at the start", ".Ana"],
		["an e-mail sign", "ana@site"],
		["a tab", "Ana\tMaria"],
		["a zero-width space", "Ana\u200bMaria"],
		["digits only", "12345"],
		["more than 4 digits, as a phone number", "ana11987"],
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
	])("accepts the normal nickname %s", (input) => {
		expect(checkNickname(input)).toMatchObject({ ok: true });
	});
});

describe("nicknameKey", () => {
	it("gives the key of checkNickname, also for a blocked nickname", () => {
		expect(nicknameKey(" ＡＮＡ ")).toBe("ana");
		expect(nicknameKey("Fuckboy")).toBe("fuckboy");
	});
});
