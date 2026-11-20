/**
 * Small pure JSON/error helpers shared across the main-process library modules.
 *
 * `isRecord` is the structural guard every file reader uses to tell a parsed
 * object from an array or a primitive; `errorMessage` / `messageOf` are the two
 * identical spellings of "an Error's message, else the stringified value". They
 * are leaf helpers with no imports.
 */

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function errorMessage(error: unknown): string {
  return error instanceof Error && error.message.length > 0
    ? error.message
    : String(error);
}

export function messageOf(error: unknown): string {
  return error instanceof Error && error.message.length > 0
    ? error.message
    : String(error);
}
