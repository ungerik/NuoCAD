// The colours of an assembly's STEP file, apart from the order they come in. OCCT writes one block of them for each part
// that has any, and takes the blocks' order from where the parts lie in memory, so it changes from run to run, in today's
// adapter as in the module (docs/kernel-km2-exchange-sections.md, "The order of colours in an assembly's file"). The owner
// decided on 2026-12-29 that a comparison takes the blocks in any order, and everything else as strictly as before.

const BLOCK = "MECHANICAL_DESIGN_GEOMETRIC_PRESENTATION_REPRESENTATION";

export interface StepData {
  /** The lines of the data before the first block of colours. */
  readonly lines: readonly string[];
  /** The blocks, sorted: each one entity with all it leads to written into it in place of its number, but for what stands
   *  in `lines`, the coloured faces and solids among them, which keep theirs. */
  readonly colours: readonly string[];
  /** Entities behind the first block that no block leads to, in the file's order and written the same way. */
  readonly others: readonly string[];
  /** How many entities stand behind the first block: a colour that two blocks share is one, a repeated one two. */
  readonly entities: number;
}

/** The data of a STEP file, from its line `DATA;` on. */
export function stepData(text: string): StepData {
  const lines = text.split(/\r?\n/), first = lines.findIndex((l) => new RegExp(`^#\\d+ = ${BLOCK}\\(`).test(l));
  if (first < 0) return { lines, colours: [], others: [], entities: 0 };
  const before = new Set(lines.slice(0, first).flatMap((l) => /^(#\d+) ?=/.exec(l)?.[1] ?? []));
  const body = new Map<string, string>(), rest: string[] = [];
  let ended = false;
  for (const s of statements(lines.slice(first).join("\n"))) {
    const [, id, what] = /^(#[1-9]\d*)=(.*);$/s.exec(s) ?? [];
    ended ||= s === "ENDSEC;";
    if (!ended && id && what && !body.has(id) && !before.has(id)) body.set(id, what);
    else rest.push(s); // what stands behind the data, what is no entity, or one whose number is taken
  }
  const led = new Set<string>();
  const written = (what: string, on: readonly string[]): string =>
    outside(what, (code) =>
      code.replace(/#\d+/g, (id) => {
        const next = body.get(id);
        if (next === undefined || on.includes(id)) return id;
        led.add(id);
        return `<${written(next, [...on, id])}>`;
      }),
    );
  const whole = [...body].map(([id, what]) => ({ id, block: what.startsWith(`${BLOCK}(`), text: written(what, [id]) }));
  const colours = whole.filter((x) => x.block && !led.has(x.id)).map((x) => x.text).sort();
  return { lines: lines.slice(0, first), colours, others: [...whole.filter((x) => !x.block && !led.has(x.id)).map((x) => x.text), ...rest], entities: body.size };
}

/** `text` with `change` made to what stands outside its strings. A quote in a string is written twice, which reads as two
 *  strings side by side. */
const outside = (text: string, change: (code: string) => string): string => text.split(/('[^']*')/).map((part, i) => (i % 2 ? part : change(part))).join("");

/** The statements of `text`, each with its semicolon, without the white space beside brackets, commas and the like, by which
 *  OCCT breaks its lines. */
function statements(text: string): string[] {
  const out: string[] = [];
  let open = "";
  text.split(/('[^']*')/).forEach((part, i) => {
    if (i % 2) return void (open += part);
    const [head = "", ...more] = part.replace(/\s+/g, " ").replace(/ ?([^\w ]|^|$) ?/g, "$1").split(";");
    open += head;
    for (const next of more) out.push(`${open};`), (open = next);
  });
  return [...out, open].filter(Boolean);
}
