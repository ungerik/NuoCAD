// How often the live 3D view asks for the design. Every second while something happens, so a change shows as the agent
// makes it; every five once a minute passed with nothing new, as each question is kept in the client's logs and an open
// chat may show its view for hours. A change, or the user at the view, brings the second back.

export const POLL_MS = 1000;
/** After a poll that failed. */
export const POLL_FAILED_MS = 4000;
export const POLL_IDLE_MS = 5000;
export const IDLE_AFTER_MS = 60_000;

export class Pace {
  private active: number;
  private last: string | null = null;

  constructor(private readonly now: () => number = () => Date.now()) {
    this.active = now();
  }

  /** Whether nothing happened for a minute. */
  get idle(): boolean {
    return this.now() - this.active >= IDLE_AFTER_MS;
  }

  /** The user is at the view. Whether it was idle: then the design is asked for at once. */
  touched(): boolean {
    const was = this.idle;
    this.active = this.now();
    return was;
  }

  /** The wait after an answer, `what` standing for all the view shows of it: one that differs from the last is news. */
  answered(what: string): number {
    if (what !== this.last) this.active = this.now();
    this.last = what;
    return this.idle ? POLL_IDLE_MS : POLL_MS;
  }

  /** The wait after a poll that failed. */
  failed(): number {
    return this.idle ? POLL_IDLE_MS : POLL_FAILED_MS;
  }
}
