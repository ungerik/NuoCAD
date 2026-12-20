// assembly.intended_contact.list (upstream crates/engine/src/cmd/intended_contacts.rs `list` and
// crates/engine/src/schema/intended_contacts.rs IntendedContacts, #32248, at b01cd9515700fedc2f2bc2051b472dc93859d65e;
// behaviour re-implemented from reading, see ATTRIBUTION.md): every pair saved as touching or overlapping by design, in
// the order saved. A side is the body by its name now; one the design no longer has keeps the name it was saved with and
// is `found: false` (it matches nothing). No occurrences yet: every side is a body.

import { contactInfo } from "../requirements.js";
import { defineCommand } from "../registry.js";
import { contactListParams } from "../requirement-params.js";
import { array, flag, object, string } from "../schema.js";

const side = object({ body: string("the body's name now (the name it was saved with, when the design no longer has it)"), name: string(), found: flag("whether the design still has it: a pair with a side it does not matches nothing") });

export const intendedContactList = defineCommand({
  id: "assembly.intended_contact.list",
  effects: "read-only",
  summary: "Every pair of bodies saved as touching or overlapping by design, with why, in the order saved.",
  params: contactListParams,
  result: object({ contacts: array(object({ a: side, b: side, reason: string() })) }),
  supported: ["no params: every saved pair"],
  rejected: ["occurrences as sides (a side names a body)"],
  read: (_p, doc) => ({ ok: true, value: { contacts: doc.state.contacts.map((c) => contactInfo(doc.state, c)) } }),
});
