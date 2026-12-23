// What an agent lit for the user (view.highlight, docs/plans/2026-12-18-agent-views.md step V3): the refs it named and
// its note, until it lights others, clears them, or the user clicks in the viewport or presses Esc. The refs are kept,
// not what they named then, so the marks follow the design when it changes; a body and a plane by the step that made
// them (view/refs.ts heldRefs), so they follow a rename. The viewport draws them (viewport/AgentMarks.tsx); they never
// touch the selection.

import { create } from "zustand";

export interface AgentMarks {
  readonly refs: readonly unknown[];
  readonly note: string | null;
  /** The design they were lit in (Snapshot.design), where alone they show (view/refs.ts litHere). */
  readonly design?: string;
}

export const useAgentMarks = create<{ readonly marks: AgentMarks | null }>(() => ({ marks: null }));

export function setAgentMarks(m: AgentMarks | null): void {
  useAgentMarks.setState({ marks: m });
}

/** The user clicked or pressed Esc: the marks go. */
export function clearAgentMarks(): void {
  if (useAgentMarks.getState().marks) useAgentMarks.setState({ marks: null });
}
