import argon2 from "argon2";
import { AdminUsersRepository } from "api/repositories/admin-users-repository.js";

export class DuplicateAdminEmailError extends Error {}

export class AdminUsersCreateService {
	async createAdminUser(
		name: string,
		username: string,
		email: string,
		password: string,
	) {
		const adminUsersRepository = new AdminUsersRepository();
		const normalizedEmail = email.trim().toLowerCase();

		// The password reset finds the admin by e-mail and refuses a match of 2
		// accounts, so a second account with the e-mail blocks the reset of the
		// first. The table has no unique index: production can already hold 2
		// equal e-mails, and the index would stop the migration on deploy.
		const sameEmail = await adminUsersRepository.findManyByEmail(
			normalizedEmail,
			1,
		);
		if (sameEmail.length > 0) {
			throw new DuplicateAdminEmailError();
		}

		const hashedPassword = await argon2.hash(password);
		const created = await adminUsersRepository.createAdminUser(
			username,
			name,
			normalizedEmail,
			hashedPassword,
		);

		return { message: "Admin user created successfully.", id: created.id };
	}
}
