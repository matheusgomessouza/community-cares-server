import { describe, expect, it } from "vitest";
import { checkNickname, nicknameKey } from "./nickname.js";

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
		"a.n.a.l",
		"Ana.c.u",
		"pu_ta",
		"c.u_Rei",
		"Ana_pu.ta",
		"pu.ta_Rei",
		"na.zi_Ana",
		"pi.ca_Rei",
		"as.s_Rei",
		"a.nal_Ana",
		"ra.pe_Ana",
		"se.x_Ana",
		"pu2ta_Ana",
		"Ana_p0.rra",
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
		"Rota_Azul",
		"Paula_Cunha",
		"Maria_Puerta",
		"Ana_Tita",
		"Lucas_Pereira",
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
