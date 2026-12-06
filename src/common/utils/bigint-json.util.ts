const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_SAFE_BIGINT = BigInt(Number.MIN_SAFE_INTEGER);

/**
 * Recursively converts Prisma `BigInt` fields into JSON-safe numbers when within
 * JS safe integer bounds, or exact decimal strings when larger.
 */
export function toJsonSafe<T>(value: T, seen = new WeakMap<object, unknown>()): T {
  if (typeof value === 'bigint') {
    const converted =
      value <= MAX_SAFE_BIGINT && value >= MIN_SAFE_BIGINT ? Number(value) : value.toString();
    return converted as unknown as T;
  }

  if (value === null || typeof value !== 'object') {
    return value;
  }

  if (value instanceof Date || value instanceof RegExp || Buffer.isBuffer(value)) {
    return value;
  }

  if (seen.has(value)) {
    return seen.get(value) as T;
  }

  if (Array.isArray(value)) {
    const output: unknown[] = [];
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
 */
export function toMinorBigInt(value: number | bigint | string, fieldName = 'amountMinor'): bigint {
  let parsed: bigint;
  if (typeof value === 'bigint') {
    parsed = value;
  } else if (typeof value === 'number') {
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

  if (parsed < 0n) {
    throw new RangeError(`${fieldName} cannot be negative`);
  }
  return parsed;
}
