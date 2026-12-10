import argon2 from "argon2";
import { AdminUsersRepository } from "api/repositories/admin-users-repository.js";

export class AdminUsersCreateService {
	async createAdminUser(
		name: string,
		username: string,
		email: string,
		password: string,
	) {
		const adminUsersRepository = new AdminUsersRepository();
		const hashedPassword = await argon2.hash(password);
		const normalizedEmail = email.trim().toLowerCase();

		await adminUsersRepository.createAdminUser(
			username,
			name,
			normalizedEmail,
			hashedPassword,
		);

		return { message: "Admin user created successfully." };
	}
}
