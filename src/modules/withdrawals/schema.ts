import { sql } from "drizzle-orm";
import { bigint, check, pgEnum, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { journalTransactions } from "../ledger/schema.ts";
import { wallets } from "../wallets/schema.ts";

export const withdrawalStatusEnum = pgEnum("withdrawal_status", ["pending", "settled", "failed"]);

export const withdrawals = pgTable(
  "withdrawals",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    walletId: uuid("wallet_id")
      .notNull()
      .references(() => wallets.id),
    amount: bigint("amount", { mode: "number" }).notNull(),
    currency: text("currency").notNull().default("USD"),
    status: withdrawalStatusEnum("status").notNull().default("pending"),
    holdTransactionId: uuid("hold_transaction_id")
      .notNull()
      .references(() => journalTransactions.id),
    settlementTransactionId: uuid("settlement_transaction_id").references(
      () => journalTransactions.id
    ),
    failureReason: text("failure_reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [check("withdrawals_amount_positive", sql`${table.amount} > 0`)]
);
