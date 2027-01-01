/** How long a text in an error is, where nothing else is said. */
export const SHOW_CHARS = 200;

/** `text`, cut short with its whole length said: an error never repeats a large input back. */
export function clip(text: string, most = SHOW_CHARS): string {
  return text.length > most ? `${text.slice(0, most)}… (${text.length} characters)` : text;
}
