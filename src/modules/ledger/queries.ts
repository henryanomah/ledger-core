import { and, desc, eq, lt, or } from "drizzle-orm";
import type { AppDatabase } from "../../db/client.ts";
import { entries, journalTransactions } from "./schema.ts";
import type { EntryDirection } from "./validation.ts";

export interface AccountEntryItem {
  id: string;
  transactionId: string;
  transactionType: string;
  direction: EntryDirection;
  amountCents: number;
  currency: string;
  description: string | null;
  createdAt: Date;
}

function inferTransactionType(referenceId: string): string {
  if (referenceId.startsWith("deposit:")) return "DEPOSIT";
  if (referenceId.startsWith("transfer:")) return "TRANSFER";
  if (referenceId.startsWith("withdrawal-hold:")) return "WITHDRAWAL_HOLD";
  if (referenceId.startsWith("withdrawal-settle:")) return "WITHDRAWAL_SETTLE";
  if (referenceId.startsWith("withdrawal-release:")) return "WITHDRAWAL_RELEASE";
  if (referenceId.startsWith("reversal:")) return "REVERSAL";
  return "LEDGER_POSTING";
}

/**
 * Queries cursor-paginated ledger entries for a single ledger account ordered (createdAt DESC, id DESC).
 */
export async function listAccountEntries(params: {
  db: Pick<AppDatabase, "select">;
  accountId: string;
  limit: number;
  cursor?: { createdAt: Date; id: string } | undefined;
}): Promise<{ items: AccountEntryItem[]; hasMore: boolean }> {
  const baseCondition = eq(entries.accountId, params.accountId);
  const whereCondition = params.cursor
    ? and(
        baseCondition,
        or(
          lt(entries.createdAt, params.cursor.createdAt),
          and(eq(entries.createdAt, params.cursor.createdAt), lt(entries.id, params.cursor.id))
        )
      )
    : baseCondition;

  const rows = await params.db
    .select({
      id: entries.id,
      transactionId: entries.transactionId,
      referenceId: journalTransactions.referenceId,
      direction: entries.direction,
      amountCents: entries.amount,
      currency: entries.currency,
      description: journalTransactions.description,
      createdAt: entries.createdAt
    })
    .from(entries)
    .innerJoin(journalTransactions, eq(entries.transactionId, journalTransactions.id))
    .where(whereCondition)
    .orderBy(desc(entries.createdAt), desc(entries.id))
    .limit(params.limit + 1);

  const hasMore = rows.length > params.limit;
  const pageRows = hasMore ? rows.slice(0, params.limit) : rows;

  return {
    items: pageRows.map((row) => ({
      id: row.id,
      transactionId: row.transactionId,
      transactionType: inferTransactionType(row.referenceId),
      direction: row.direction,
      amountCents: row.amountCents,
      currency: row.currency,
      description: row.description,
      createdAt: row.createdAt
    })),
    hasMore
  };
}
