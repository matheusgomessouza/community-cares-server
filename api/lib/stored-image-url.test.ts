import { describe, expect, it, vi } from "vitest";
import { isStoredImageUrl } from "./stored-image-url.js";

vi.mock("env.js", () => ({
	envs: {
		S3_PUBLIC_BASE_URL: "https://bucket.s3.sa-east-1.amazonaws.com/",
	},
}));

describe("isStoredImageUrl", () => {
	it("accepts a URL under locations/", () => {
		expect(
			isStoredImageUrl(
				"https://bucket.s3.sa-east-1.amazonaws.com/locations/0b6f2c1e-9d3a-4f5b-8c7d-1e2f3a4b5c6d.webp",
			),
		).toBe(true);
	});

	it("rejects a URL from another host", () => {
		expect(isStoredImageUrl("https://evil.example/locations/a.webp")).toBe(
			false,
		);
	});

	it("rejects a bucket URL outside locations/", () => {
		expect(
			isStoredImageUrl(
				"https://bucket.s3.sa-east-1.amazonaws.com/private/a",
			),
		).toBe(false);
	});

	it.each([
		"locations/../private/x.png",
		"locations/%2e%2e/private/x.png",
		"locations/%2E%2E/private/x.png",
		"locations/./0b6f2c1e-9d3a-4f5b-8c7d-1e2f3a4b5c6d.webp",
		"locations/..%2fprivate/x.png",
		"locations/0b6f2c1e-9d3a-4f5b-8c7d-1e2f3a4b5c6d.webp?x=1",
		"locations/0b6f2c1e-9d3a-4f5b-8c7d-1e2f3a4b5c6d.webp#x",
		"locations/sub/0b6f2c1e-9d3a-4f5b-8c7d-1e2f3a4b5c6d.webp",
		"locations/",
		"locations/------------------------------------.webp",
		"locations/0b6f2c1e9d3a4f5b8c7d1e2f3a4b5c6d0000.webp",
		"locations/0B6F2C1E-9D3A-4F5B-8C7D-1E2F3A4B5C6D.webp",
		"locations/0b6f2c1e-9d3a-4f5b-8c7d-1e2f3a4b5c6d.svg",
		"locations/0b6f2c1e-9d3a-4f5b-8c7d-1e2f3a4b5c6d.WEBP",
	])(
		"rejects the path %s, which leaves locations/ or is not an uploaded key",
		(path) => {
			expect(
				isStoredImageUrl(
					`https://bucket.s3.sa-east-1.amazonaws.com/${path}`,
				),
			).toBe(false);
		},
	);

	it("rejects a value that is not a string", () => {
		expect(isStoredImageUrl(undefined)).toBe(false);
		expect(isStoredImageUrl(null)).toBe(false);
		expect(isStoredImageUrl(10)).toBe(false);
	});
});
