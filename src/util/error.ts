// What a caught value says. No imports.

/** A caught value's message: an Error's `message`, anything else as text. */
export const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));
