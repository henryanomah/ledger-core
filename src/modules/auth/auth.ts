import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { admin, bearer } from "better-auth/plugins";
import type { AppDatabase } from "../../db/client.ts";
import * as schema from "../../db/schema/index.ts";

export interface CreateAuthOptions {
  db: AppDatabase;
  secret: string;
  baseURL: string;
  onUserCreated: (userId: string) => Promise<void>;
}

/**
 * Configures Better Auth with Drizzle PostgreSQL sessions, Bearer tokens, and Admin RBAC.
 */
export function createAuth({ db, secret, baseURL, onUserCreated }: CreateAuthOptions) {
  return betterAuth({
    database: drizzleAdapter(db, {
      provider: "pg",
      schema
    }),
    secret,
    baseURL,
    emailAndPassword: {
      enabled: true
    },
    plugins: [bearer(), admin()],
    databaseHooks: {
      user: {
        create: {
          after: async (user) => {
            await onUserCreated(user.id);
          }
        }
      }
    }
  });
}

export type AppAuth = ReturnType<typeof createAuth>;
