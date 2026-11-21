// Answers that can be overtaken. The UI asks the runtime for something, or waits on other work, and by the time the
// answer arrives it may not count any more: a later request began (a newer preview, a later replay position) or what it
// was for went away (the replay ended, the audio was cleared). Each kind of answer has one Overtaking. Its check is
// taken when the work is asked for and read when it answers, so work that waits in the mutation queue is overtaken by a
// request made while it waited.

/** Whether the work this check was taken for still counts: nothing has overtaken it. */
export type Current = () => boolean;

export interface Overtaking {
  /** A new request: it overtakes every check taken before it, so only the latest request's answer counts. */
  begin(): Current;
  /** Work beside the requests: it overtakes nothing (several may be out at once) and a later begin or cancel overtakes it. */
  watch(): Current;
  /** Overtakes every check taken so far, with no new request. */
  cancel(): void;
}

export function overtaking(): Overtaking {
  let newest = 0;
  const check = (): Current => {
    const mine = newest;
    return () => mine === newest;
  };
  return {
    begin() {
      newest++;
      return check();
    },
    watch: check,
    cancel() {
      newest++;
    },
  };
}
