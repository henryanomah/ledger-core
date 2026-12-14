import { createHash } from "node:crypto";

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }

  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      const entry = record[key];
      if (entry !== undefined) {
        sorted[key] = canonicalize(entry);
      }
    }
    return sorted;
  }

  return value;
}

/**
 * Computes a deterministic SHA-256 hex digest of a JSON-serializable request payload.
 */
export function hashRequestPayload(payload: unknown): string {
  const serialized = JSON.stringify(canonicalize(payload ?? null));
  return createHash("sha256").update(serialized).digest("hex");
}
