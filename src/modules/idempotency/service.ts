import { and, eq } from "drizzle-orm";
import type { AppDatabase } from "../../db/client.ts";
import { hashRequestPayload } from "./hash.ts";
import { idempotencyKeys } from "./schema.ts";

export const DEFAULT_STALE_AFTER_MS = 30_000;

export type AppTransaction = Parameters<Parameters<AppDatabase["transaction"]>[0]>[0];

export interface IdempotentResult<T = unknown> {
  status: number;
  body: T;
}

export type IdempotentOutcome<T = unknown> =
  | { kind: "executed"; status: number; body: T }
  | { kind: "replayed"; status: number; body: unknown }
  | { kind: "mismatch" }
  | { kind: "in_flight" };

export interface ExecuteIdempotentParams<T> {
  db: AppDatabase;
  userId: string;
  endpoint: string;
  key: string;
  payload: unknown;
  staleAfterMs?: number;
  handler: (tx: AppTransaction) => Promise<IdempotentResult<T>>;
}

interface ClaimParams {
  db: AppDatabase;
  userId: string;
  endpoint: string;
  key: string;
  requestHash: string;
  staleAfterMs: number;
}

type ClaimResult =
  | { kind: "claimed"; recordId: string; leaseUpdatedAt: Date }
  | { kind: "replayed"; status: number; body: unknown }
  | { kind: "mismatch" }
  | { kind: "in_flight" };

async function claimIdempotencyKey({
  db,
  userId,
  endpoint,
  key,
  requestHash,
  staleAfterMs
}: ClaimParams): Promise<ClaimResult> {
  const now = new Date();
  const [inserted] = await db
    .insert(idempotencyKeys)
    .values({
      userId,
      endpoint,
      key,
      requestHash,
      status: "in_progress",
      createdAt: now,
      updatedAt: now
    })
    .onConflictDoNothing({
      target: [idempotencyKeys.userId, idempotencyKeys.endpoint, idempotencyKeys.key]
    })
    .returning();

  if (inserted) {
    return { kind: "claimed", recordId: inserted.id, leaseUpdatedAt: inserted.updatedAt };
  }

  const [existing] = await db
    .select()
    .from(idempotencyKeys)
    .where(
      and(
        eq(idempotencyKeys.userId, userId),
        eq(idempotencyKeys.endpoint, endpoint),
        eq(idempotencyKeys.key, key)
      )
    );

  if (!existing) {
    return { kind: "in_flight" };
  }

  if (existing.requestHash !== requestHash) {
    return { kind: "mismatch" };
  }

  if (existing.status === "completed") {
    return {
      kind: "replayed",
      status: existing.responseStatus ?? 200,
      body: existing.responseBody
    };
  }

  const staleCutoff = new Date(Date.now() - staleAfterMs);
  if (existing.updatedAt > staleCutoff) {
    return { kind: "in_flight" };
  }

  const reclaimTime = new Date();
  const [reclaimed] = await db
    .update(idempotencyKeys)
    .set({ updatedAt: reclaimTime })
    .where(
      and(
        eq(idempotencyKeys.id, existing.id),
        eq(idempotencyKeys.status, "in_progress"),
        eq(idempotencyKeys.updatedAt, existing.updatedAt)
      )
    )
    .returning();

  if (!reclaimed) {
    return { kind: "in_flight" };
  }

  return { kind: "claimed", recordId: reclaimed.id, leaseUpdatedAt: reclaimed.updatedAt };
}

/**
 * Coordinates idempotency key claiming, fenced atomic DB execution + response persistence,
 * replay, payload-mismatch detection, and stale in-progress crash recovery.
 */
export async function executeIdempotent<T>({
  db,
  userId,
  endpoint,
  key,
  payload,
  staleAfterMs = DEFAULT_STALE_AFTER_MS,
  handler
}: ExecuteIdempotentParams<T>): Promise<IdempotentOutcome<T>> {
  const requestHash = hashRequestPayload(payload);
  const claim = await claimIdempotencyKey({
    db,
    userId,
    endpoint,
    key,
    requestHash,
    staleAfterMs
  });

  if (claim.kind !== "claimed") {
    return claim;
  }

  try {
    const result = await db.transaction(async (tx) => {
      const handlerResult = await handler(tx);

      const [completed] = await tx
        .update(idempotencyKeys)
        .set({
          status: "completed",
          responseStatus: handlerResult.status,
          responseBody: handlerResult.body,
          updatedAt: new Date()
        })
        .where(
          and(
            eq(idempotencyKeys.id, claim.recordId),
            eq(idempotencyKeys.status, "in_progress"),
            eq(idempotencyKeys.updatedAt, claim.leaseUpdatedAt)
          )
        )
        .returning();

      if (!completed) {
        throw new Error("Idempotency lease lost to concurrent recovery");
      }

      return handlerResult;
    });

    return {
      kind: "executed",
      status: result.status,
      body: result.body
    };
  } catch (error) {
    await db
      .delete(idempotencyKeys)
      .where(
        and(
          eq(idempotencyKeys.id, claim.recordId),
          eq(idempotencyKeys.status, "in_progress"),
          eq(idempotencyKeys.updatedAt, claim.leaseUpdatedAt)
        )
      );
    throw error;
  }
}
