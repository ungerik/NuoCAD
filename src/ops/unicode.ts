// Text a file must not carry as is: characters XML 1.0 cannot hold or advises against (§2.2), and characters that show
// nothing (zero-width spaces, bidi controls, tag characters). For any writer that puts a person's or an agent's text
// into a file; src/ops/threemf.ts is the first.

/** A text as cleanText left it, and the distinct code points it changed, in the order they first appear. */
export interface CleanText {
  readonly text: string;
  /** Written as U+FFFD, so the gap shows. */
  readonly replaced: readonly number[];
  /** Left out: they show nothing, so the text reads as before. */
  readonly dropped: readonly number[];
}

/** A control character, a lone surrogate or a noncharacter: XML 1.0 cannot hold the C0 controls other than tab, line
 *  feed and carriage return, a lone surrogate, U+FFFE or U+FFFF, and advises against DEL, most C1 controls and the other
 *  noncharacters (U+FDD0–U+FDEF and each plane's last two; §2.2). All of them carry no text, so all are replaced. */
function unwritable(c: number): boolean {
  return (c < 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0d) || (c >= 0x7f && c <= 0x9f) || (c >= 0xd800 && c <= 0xdfff) || (c >= 0xfdd0 && c <= 0xfdef) || (c & 0xfffe) === 0xfffe;
}

/** It shows nothing and has no use in a name or a title: zero-width spaces (U+200B, U+2060, U+FEFF, U+180E), the soft
 *  hyphen, bidi controls (U+061C, U+200E, U+200F, U+202A–U+202E, U+2066–U+2069), invisible operators and deprecated
 *  format characters (U+2061–U+2064, U+206A–U+206F), interlinear annotation marks (U+FFF9–U+FFFB), blank Hangul fillers
 *  (U+115F, U+1160, U+3164, U+FFA0) and tag characters (U+E0000–U+E007F, which can hide text from a person but not from an
 *  agent; the subdivision flags of England, Scotland and Wales are made of them, so they become a plain black flag). Kept:
 *  the zero-width joiner and non-joiner and the variation selectors, which other emoji and some scripts need. */
function invisible(c: number): boolean {
  return (
    c === 0xad || c === 0x061c || c === 0x115f || c === 0x1160 || c === 0x180e || c === 0x200b || c === 0x200e || c === 0x200f ||
    (c >= 0x202a && c <= 0x202e) || (c >= 0x2060 && c <= 0x2064) || (c >= 0x2066 && c <= 0x206f) ||
    c === 0x3164 || c === 0xfeff || c === 0xffa0 || (c >= 0xfff9 && c <= 0xfffb) || (c >= 0xe0000 && c <= 0xe007f)
  );
}

/** `s` with each control character, lone surrogate and noncharacter written as U+FFFD and each invisible one left out; tab, line feed and
 *  carriage return are kept (a writer escapes them where its format would change them). */
export function cleanText(s: string): CleanText {
  let text = "";
  const replaced = new Set<number>();
  const dropped = new Set<number>();
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (unwritable(c)) {
      replaced.add(c);
      text += "�";
    } else if (invisible(c)) dropped.add(c);
    else text += ch;
  }
  return { text, replaced: [...replaced], dropped: [...dropped] };
}

const MAX_LISTED = 8;
const hex = (c: number) => `U+${c.toString(16).toUpperCase().padStart(4, "0")}`;
const listed = (cs: readonly number[]) => cs.slice(0, MAX_LISTED).map(hex).join(", ") + (cs.length > MAX_LISTED ? ` and ${cs.length - MAX_LISTED} more` : "");

/** What cleanText changed in `field`, for a result's warnings; null when it changed nothing. */
export function cleanNote(field: string, k: CleanText): string | null {
  const parts: string[] = [];
  if (k.replaced.length) parts.push(`${listed(k.replaced)} written as U+FFFD (${k.replaced.length === 1 ? "a control character, surrogate or noncharacter" : "control characters, surrogates or noncharacters"})`);
  if (k.dropped.length) parts.push(`${listed(k.dropped)} left out (invisible)`);
  return parts.length ? `${field}: ${parts.join("; ")}` : null;
}
