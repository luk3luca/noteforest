/**
 * Shared structural type guards for the anchor model.
 *
 * The anchor modules and a couple of other core files used to carry their own
 * copies of these tiny predicates. They live here so the split `anchors/`
 * modules and `validation.ts` can share one source of truth.
 */

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isString(value: unknown): value is string {
  return typeof value === 'string';
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function isInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value);
}
