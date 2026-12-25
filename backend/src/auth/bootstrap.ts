import { hashPassword } from './password.ts';
import type { UserRepository } from '../db/repositories.ts';

/**
 * Provisions an admin account solely from server environment variables.
 * Never creates a hardcoded default admin password.
 */
export async function provisionAdminFromEnv(
  users: UserRepository,
  env: { adminEmail?: string; adminPassword?: string; adminName?: string },
): Promise<boolean> {
  if (!env.adminEmail || !env.adminPassword) return false;
  const passwordHash = await hashPassword(env.adminPassword);
  await users.upsertAdmin({
    email: env.adminEmail,
    passwordHash,
    name: env.adminName ?? 'Administrator',
  });
  return true;
}
