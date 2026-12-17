/**
 * @file bigint-json.util.ts
 * @description Helpers for converting Prisma `BigInt` values into JSON-safe numbers/strings
 * and parsing currency amounts in minor units into validated non-negative `BigInt` integers.
 * @architecture Shared utility in `src/common/utils/` used when serializing database records
 * containing PostgreSQL `BIGINT` columns (since `JSON.stringify` throws on `BigInt`) and
 * validating exact integer currency amounts.
 */

// Bounds within which a BigInt fits inside a standard JS number without losing integer precision.
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_SAFE_BIGINT = BigInt(Number.MIN_SAFE_INTEGER);

/**
 * Recursively converts Prisma `BigInt` fields into JSON-safe numbers when within
 * JS safe integer bounds, or exact decimal strings when larger.
 *
 * @param value Any primitive, array, or object tree (typically a Prisma query result).
 * @param seen WeakMap tracking already-visited objects to avoid infinite loops on circular graphs.
 * @returns A cloned structure with all `BigInt` values converted to `number` or `string`.
 */
export function toJsonSafe<T>(value: T, seen = new WeakMap<object, unknown>()): T {
  if (typeof value === 'bigint') {
    // Why: JSON.stringify throws on BigInt; fall back to a decimal string if outside JS safe integer range.
    const converted =
      value <= MAX_SAFE_BIGINT && value >= MIN_SAFE_BIGINT ? Number(value) : value.toString();
    return converted as unknown as T;
  }

  if (value === null || typeof value !== 'object') {
    return value;
  }

  // Preserve built-in binary/date/regex objects as-is instead of walking their keys.
  if (value instanceof Date || value instanceof RegExp || Buffer.isBuffer(value)) {
    return value;
  }

  // Why: Return the mapped clone if we have already visited this object (prevents circular recursion crashes).
  if (seen.has(value)) {
    return seen.get(value) as T;
  }

  if (Array.isArray(value)) {
    const output: unknown[] = [];
    // Register the container before recursing so self-referential items resolve to `output`.
    seen.set(value, output);
    for (const item of value) {
      output.push(toJsonSafe(item, seen));
    }
    return output as unknown as T;
  }

  const output: Record<string, unknown> = {};
  seen.set(value, output);
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    output[key] = toJsonSafe(entry, seen);
  }
  return output as T;
}

/**
 * Converts a minor-unit amount (number | bigint | numeric string) to a validated non-negative BigInt.
 *
 * @param value Raw monetary value in minor units (e.g., paise or cents).
 * @param fieldName Label included in RangeError messages if validation fails.
 * @returns Validated non-negative `BigInt` amount.
 */
export function toMinorBigInt(value: number | bigint | string, fieldName = 'amountMinor'): bigint {
  // Step 1: Normalize the input into a BigInt based on its type, rejecting floats or invalid strings.
  let parsed: bigint;
  if (typeof value === 'bigint') {
    parsed = value;
  } else if (typeof value === 'number') {
    // Why: Minor currency units must be exact whole numbers; decimals or oversized floats cause rounding bugs.
    if (!Number.isSafeInteger(value)) {
      throw new RangeError(`${fieldName} must be a safe integer in minor currency units`);
    }
    parsed = BigInt(value);
  } else {
    const trimmed = value.trim();
    if (!/^-?\d+$/.test(trimmed)) {
      throw new RangeError(`${fieldName} must be a valid integer string in minor currency units`);
    }
    parsed = BigInt(trimmed);
  }

  // Step 2: Reject negative amounts since minor-unit monetary inputs here must be >= 0.
  if (parsed < 0n) {
    throw new RangeError(`${fieldName} cannot be negative`);
  }
  return parsed;
}
