const brtDay = new Intl.DateTimeFormat("en-CA", {
	timeZone: "America/Sao_Paulo",
	year: "numeric",
	month: "2-digit",
	day: "2-digit",
});

// ADR-002 dates the records in America/Sao_Paulo. The server clock is UTC, so
// a sign-in at 22:00 in Brazil would get the next day. The result is midnight
// UTC of the Brazilian day, the value that a Prisma @db.Date column keeps.
export function brtDate(now: Date = new Date()): Date {
	return new Date(`${brtDay.format(now)}T00:00:00.000Z`);
}

export function isoDate(date: Date): string {
	return date.toISOString().slice(0, 10);
}
