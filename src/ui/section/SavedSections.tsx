// The Section Analysis dialog's list of the design's saved sections (upstream dialogs_dense.rs saved_section_rows): a click
// shows one, in place of what is on show, and the dialog goes on from it; each can be renamed or deleted; the name field
// keeps the whole section on show as one more.

import { useState } from "react";
import { shownSaved, type SavedSection } from "../../ops/section";
import { Button, Input } from "../components/ui/index.js";
import { useStore } from "../store";
import { deleteSaved, renameSection, saveShown, showSavedAlone } from "./actions";

const NONE: readonly SavedSection[] = [];

export function SavedSections() {
  const saved = useStore((s) => s.snapshot?.state.savedSections) ?? NONE;
  const section = useStore((s) => s.snapshot?.state.section);
  const busy = useStore((s) => s.busy);
  const [name, setName] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);
  const live = Boolean(section?.planes.length);
  if (!saved.length && !live) return null;
  const shown = section ? shownSaved(section, saved) : null;
  const ok = !busy && name.trim() !== "" && (renaming !== null || live);
  const act = async () => {
    if (!ok || !(await (renaming !== null ? renameSection(renaming, name) : saveShown(name.trim())))) return;
    setName("");
    setRenaming(null);
  };
  return (
    <>
      <span className="lbl full">Saved sections</span>
      {saved.map((x) => (
        <div key={x.name} className="saved-section full">
          <Button variant="unstyled" size="unstyled" className="what" aria-pressed={x.name === shown} disabled={busy} title={`show ${x.name} in place of the section on show`} onClick={() => void showSavedAlone(x.name)}>
            {x.name}
          </Button>
          <Button variant="unstyled" size="unstyled" className="btn" disabled={busy} aria-label={`Rename ${x.name}`} title="Rename" onClick={() => (setRenaming(x.name), setName(x.name))}>
            Rename
          </Button>
          <Button variant="unstyled" size="unstyled" className="btn" disabled={busy} aria-label={`Delete ${x.name}`} title="Delete this saved section" onClick={() => (void deleteSaved(x.name), renaming === x.name && (setRenaming(null), setName("")))}>
            Delete
          </Button>
        </div>
      ))}
      <span className="lbl">Name</span>
      <Input
        unstyled
        type="text"
        aria-label="Saved section name"
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          // Enter here saves the name, not the dialog's plane.
          if (e.key !== "Enter") return;
          e.stopPropagation();
          void act();
        }}
      />
      <span />
      <Button variant="unstyled" size="unstyled" className="btn" disabled={!ok} title={renaming !== null ? `rename ${renaming}` : "keep the section on show, all its planes, under this name"} onClick={() => void act()}>
        {renaming !== null ? "Rename" : "Save as…"}
      </Button>
    </>
  );
}
