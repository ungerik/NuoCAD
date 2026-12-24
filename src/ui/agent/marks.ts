// What an agent lit for the user (view.highlight, docs/plans/2026-12-18-agent-views.md step V3): the refs it named and
// its note, until it lights others, clears them, or the user clicks in the viewport or presses Esc. What they named is
// kept by names that last (view/refs.ts heldRefs), with what the steps had built then (`built`), so the marks follow the
// design when it changes. The viewport draws them (viewport/AgentMarks.tsx); they never touch the selection.

import { create } from "zustand";
import type { Marks } from "../../view/refs.js";

export type AgentMarks = Marks;

export const useAgentMarks = create<{ readonly marks: AgentMarks | null }>(() => ({ marks: null }));

export function setAgentMarks(m: AgentMarks | null): void {
  useAgentMarks.setState({ marks: m });
}

/** The user clicked or pressed Esc: the marks go. */
export function clearAgentMarks(): void {
  if (useAgentMarks.getState().marks) useAgentMarks.setState({ marks: null });
}
