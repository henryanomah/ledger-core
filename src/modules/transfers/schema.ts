import { sql } from "drizzle-orm";
import { bigint, check, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { journalTransactions } from "../ledger/schema.ts";
import { wallets } from "../wallets/schema.ts";

export const transfers = pgTable(
  "transfers",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    fromWalletId: uuid("from_wallet_id")
      .notNull()
      .references(() => wallets.id),
    toWalletId: uuid("to_wallet_id")
      .notNull()
      .references(() => wallets.id),
    amount: bigint("amount", { mode: "number" }).notNull(),
    currency: text("currency").notNull().default("USD"),
    journalTransactionId: uuid("journal_transaction_id")
      .notNull()
      .references(() => journalTransactions.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    check("transfers_amount_positive", sql`${table.amount} > 0`),
    check("transfers_distinct_wallets", sql`${table.fromWalletId} <> ${table.toWalletId}`)
  ]
);
