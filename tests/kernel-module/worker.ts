// The exercise in a browser's module worker (runtimes.check.ts): the module loads itself from the page's server.
import { exercise } from "./exercise.js";

const send = (body: string) => fetch("/done", { method: "POST", body });
const from = "/nuocad-kernel.js";
try {
  const { default: start } = await import(/* @vite-ignore */ from);
  await send(await exercise(start, new Uint8Array(await (await fetch("/file.step")).arrayBuffer())));
} catch (e) {
  await send(`failed: ${String((e as Error).stack ?? e)}`);
}
