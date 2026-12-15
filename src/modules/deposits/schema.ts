import { sql } from "drizzle-orm";
import { bigint, check, pgEnum, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { journalTransactions } from "../ledger/schema.ts";
import { wallets } from "../wallets/schema.ts";

export const depositStatusEnum = pgEnum("deposit_status", ["pending", "succeeded", "failed"]);

export const deposits = pgTable(
  "deposits",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    walletId: uuid("wallet_id")
      .notNull()
      .references(() => wallets.id),
    amount: bigint("amount", { mode: "number" }).notNull(),
    currency: text("currency").notNull().default("USD"),
    status: depositStatusEnum("status").notNull().default("pending"),
    provider: text("provider").notNull(),
    providerReference: text("provider_reference").unique(),
    journalTransactionId: uuid("journal_transaction_id").references(() => journalTransactions.id),
    failureReason: text("failure_reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [check("deposits_amount_positive", sql`${table.amount} > 0`)]
);

export const stripeWebhookEvents = pgTable("stripe_webhook_events", {
  eventId: text("event_id").primaryKey(),
  eventType: text("event_type").notNull(),
  paymentIntentId: text("payment_intent_id"),
  processedAt: timestamp("processed_at", { withTimezone: true }).notNull().defaultNow()
});
