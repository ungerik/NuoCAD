// The command line of the scripts in this folder, by the contract of the repository's scripts (scripts/tests/run.sh):
// --help prints the usage and exits 0; an unknown flag, or a flag without its value, exits 2 with the usage before
// anything has run.

export interface Flags {
  /** Each flag given, with its values in the order given; a flag that takes none has an empty string. */
  readonly given: ReadonlyMap<string, readonly string[]>;
  /** What is no flag. */
  readonly rest: readonly string[];
}

/** This process's environment without the kernel gate's switches (tests/kernel-gate/switch.ts): one left set in the shell
 *  would change what a script runs without its report saying so. */
export const withoutSwitches = (): NodeJS.ProcessEnv => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^KERNEL(_|$)/.test(k)));

/** Reads `args`; `takes` says of every flag whether a value follows it. */
export function readFlags(usage: string, takes: Readonly<Record<string, boolean>>, rest: boolean, args: readonly string[] = process.argv.slice(2)): Flags {
  const wrong = (what: string): never => {
    console.error(`${what}\n${usage}`);
    process.exit(2);
  };
  if (args.includes("--help") || args.includes("-h")) {
    console.log(usage);
    process.exit(0);
  }
  const given = new Map<string, string[]>(), others: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (!a.startsWith("-")) {
      if (!rest) wrong(`unknown argument: ${a}`);
      others.push(a);
      continue;
    }
    if (!(a in takes)) wrong(`unknown argument: ${a}`);
    const v = takes[a] ? args[++i] : "";
    if (v === undefined || (takes[a] && (!v || v.startsWith("-")))) wrong(`${a} needs a value`);
    given.set(a, [...(given.get(a) ?? []), v!]);
  }
  return { given, rest: others };
}
