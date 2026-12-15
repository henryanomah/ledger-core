import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uuid,
  type AnyPgColumn
} from "drizzle-orm/pg-core";

export const ledgerAccountTypeEnum = pgEnum("ledger_account_type", [
  "asset",
  "liability",
  "equity",
  "revenue",
  "expense"
]);

export const entryDirectionEnum = pgEnum("entry_direction", ["debit", "credit"]);

export const ledgerAccounts = pgTable("ledger_accounts", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull().unique(),
  accountType: ledgerAccountTypeEnum("account_type").notNull(),
  currency: text("currency").notNull().default("USD"),
  allowNegative: boolean("allow_negative").notNull().default(false),
  balance: bigint("balance", { mode: "number" }).notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
});

export const journalTransactions = pgTable("journal_transactions", {
  id: uuid("id").defaultRandom().primaryKey(),
  referenceId: text("reference_id").notNull().unique(),
  description: text("description"),
  reversesTransactionId: uuid("reverses_transaction_id")
    .unique()
    .references((): AnyPgColumn => journalTransactions.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
});

export const entries = pgTable(
  "entries",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    transactionId: uuid("transaction_id")
      .notNull()
      .references(() => journalTransactions.id, { onDelete: "cascade" }),
    accountId: uuid("account_id")
      .notNull()
      .references(() => ledgerAccounts.id),
    direction: entryDirectionEnum("direction").notNull(),
    amount: bigint("amount", { mode: "number" }).notNull(),
    currency: text("currency").notNull().default("USD"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    check("entries_amount_positive", sql`${table.amount} > 0`),
    index("entries_account_created_id_idx").on(table.accountId, table.createdAt, table.id)
  ]
);
