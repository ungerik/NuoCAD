// The model card's post-processing (infer_hf.py, infer_vllm.py): the drawing is the first `<svg …>…</svg>` in the
// model's text. Apart from the pipeline's maths (unlimitedSvg.ts) so the providers and the bridge load no sketch code.

/** The first `<svg …>…</svg>` in the text, or null. */
export function extractSvg(raw: string): string | null {
  return /<svg\b[\s\S]*?<\/svg>/.exec(raw)?.[0] ?? null;
}
