import { dbErrorSummary } from "api/lib/db-error.js";
import { logger } from "api/lib/logger.js";
import { AssistantUsageRepository } from "api/repositories/assistant-usage-repository.js";

// The privacy text says that the server deletes the daily counts on the next
// UTC day. The writes also delete them, but a day can have no question.
export async function deleteOldAssistantUsage() {
	try {
		await new AssistantUsageRepository().deleteOldDays();
	} catch (error) {
		logger.error(
			{ db: dbErrorSummary(error) },
			"Assistant usage cleanup failed",
		);
	}
}
