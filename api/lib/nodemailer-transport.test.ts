import { beforeEach, describe, expect, it, vi } from "vitest";

const { createTransport } = vi.hoisted(() => ({
	createTransport: vi.fn(() => ({ sendMail: vi.fn() })),
}));

vi.mock("nodemailer", () => ({ default: { createTransport } }));
vi.mock("env.js", () => ({ envs: {} }));

import { createNodemailerTransport } from "api/lib/nodemailer-transport.js";

const base = {
	host: "smtp.resend.com",
	user: "resend",
	pass: "key",
	from: "a@b.c",
};

describe("createNodemailerTransport", () => {
	beforeEach(() => createTransport.mockClear());

	it.each([
		[465, true],
		[2465, true],
		[587, false],
		[2587, false],
	])("sets secure for port %i to %s", (port, secure) => {
		createNodemailerTransport({ ...base, port });

		expect(createTransport).toHaveBeenCalledWith(
			expect.objectContaining({ port, secure }),
		);
	});

	it("keeps an explicit SMTP_SECURE", () => {
		createNodemailerTransport({ ...base, port: 2465, secure: false });

		expect(createTransport).toHaveBeenCalledWith(
			expect.objectContaining({ port: 2465, secure: false }),
		);
	});
});
