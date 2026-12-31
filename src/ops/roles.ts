// How a role is written: the name a step gives a face, an edge or a corner (docs/design.md). No imports, so the MCP tools
// and the live 3D view read roles without the op layer (tests/library.test.ts).

/** A role that holds a position number (`face:<k>`: a face whose history the kernel did not report; `edge:<k>`: an edge
 *  between other than two faces), alone or inside another role, with any `#n` after it: the number moves when an earlier
 *  step is amended, so a reference to it is refused (cadops.ts numberedRole). */
export const POSITIONAL_ROLE = /(^|[:|(@+])(face|edge|vertex):\d+(?=$|[|)#@+])/;

/** An imported face's role as the import names it (`readStep`). */
export const IMPORTED_FACE = /^f[1-9][0-9]*$/u;

/** What a pattern writes between its step and the place of a copy (`<step>~3`, `<step>~3.2`; bodyPattern.ts patternMaker). */
export const PLACE_MARK = "~";

/** The step that made a body, of the body's maker: a pattern makes several, each known by the step and its place. */
export function makerStep(maker: string): string {
  const at = maker.indexOf(PLACE_MARK);
  return at < 0 ? maker : maker.slice(0, at);
}

/** A role's parts between `|` outside parentheses: the faces an edge or corner lies between (a round's own name holds the
 *  edge it replaced in parentheses, `s3:blend(side:l1|top)`). */
export function roleParts(role: string): string[] {
  const out: string[] = [];
  let depth = 0, from = 0;
  for (let i = 0; i < role.length; i++) {
    const c = role[i];
    if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (c === "|" && depth === 0) {
      out.push(role.slice(from, i));
      from = i + 1;
    }
  }
  out.push(role.slice(from));
  return out;
}
