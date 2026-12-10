import { envs } from "env.js";

// POST /uploads writes only keys of this form: a randomUUID() and the extension
// that api/lib/image.ts reads from the bytes (api/services/storage/s3.ts).
const STORED_KEY =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$/;

/**
 * A client can send any string as image_url. Only a URL under the bucket that
 * POST /uploads writes to is accepted, so the database cannot hold a foreign
 * URL that the client never uploaded.
 *
 * A prefix check alone accepts "<base>/locations/../private/x.png". The browser
 * resolves "..", "." and their %2e forms before it requests the image, so that
 * URL loads an object outside locations/. The key after the prefix must match
 * the form that POST /uploads writes.
 */
export function isStoredImageUrl(value: unknown): value is string {
	if (typeof value !== "string") {
		return false;
	}

	const prefix = `${envs.S3_PUBLIC_BASE_URL.replace(/\/+$/, "")}/locations/`;

	return (
		value.startsWith(prefix) && STORED_KEY.test(value.slice(prefix.length))
	);
}
