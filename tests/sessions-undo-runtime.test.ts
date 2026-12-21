// The recorded sessions' undo/redo and runtime checks. tests/sessions-recorded.ts says what they are and why they are split
// over test files by kind.
import { describeRecordings } from "./sessions-recorded.js";

describeRecordings("undo-runtime");
