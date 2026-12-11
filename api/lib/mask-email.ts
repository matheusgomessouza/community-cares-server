export function maskEmail(email: string) {
	const [localPart, domain] = email.split("@");

	if (!domain) return "***";

	return `${localPart.slice(0, 1)}***@${domain}`;
}
