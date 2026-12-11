// The id columns are Postgres int4. A larger id reached Prisma and gave 500.
const MAX_ID = 2_147_483_647;

/**
 * Number("0x10"), Number(" 5 ") and Number("1e3") all give integers, so a
 * check on the converted value accepted ids that are not plain digits.
 */
export function positiveId(value: unknown): number | undefined {
	const id =
		typeof value === "string"
			? /^[1-9]\d{0,9}$/.test(value)
				? Number(value)
				: undefined
			: value;

	return typeof id === "number" &&
		Number.isSafeInteger(id) &&
		id > 0 &&
		id <= MAX_ID
		? id
		: undefined;
}
