import { pgEnum, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { user } from "../auth/schema.ts";
import { ledgerAccounts } from "../ledger/schema.ts";

export const walletStatusEnum = pgEnum("wallet_status", [
  "active",
  "frozen",
  "closed",
]);

export const wallets = pgTable("wallets", {
  id: uuid("id").defaultRandom().primaryKey(),
  userId: text("user_id")
    .notNull()
    .unique()
    .references(() => user.id, { onDelete: "cascade" }),
  ledgerAccountId: uuid("ledger_account_id")
    .notNull()
    .unique()
    .references(() => ledgerAccounts.id),
  currency: text("currency").notNull().default("USD"),
  status: walletStatusEnum("status").notNull().default("active"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});
