// A stand-in subprocess adapter for tests/bridge.test.ts, in the protocol docs/compute-bridge.md describes: one JSON
// line on stdin ({"kind", "input"}), JSON lines on stdout ({"type": "progress" | "result" | "error"}). `input.mode`
// picks what it does:
//   echo      progress twice, then the result {kind, input, pid}
//   error     an error line with input.code
//   sleep     writes its pid to input.pidFile, then waits for ever (until killed)
//   flood     writes lines until it is stopped
//   crash     writes to stderr and exits 3 without a result
//   noise     a line that is not JSON, then the result
//   wrapper   starts a worker that ignores SIGTERM (its pid in input.pidFile) and waits; the wrapper itself ends on
//             SIGTERM, as a shell script or a Python launcher does, leaving the worker
import { spawn } from "node:child_process";
import fs from "node:fs";

let text = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => (text += c));
process.stdin.on("end", () => {
  const { kind, input } = JSON.parse(text.split("\n")[0]);
  const say = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
  switch (input.mode) {
    case "echo":
      say({ type: "progress", message: "half way", fraction: 0.5 });
      say({ type: "progress", message: "nearly", fraction: 0.9 });
      say({ type: "result", output: { kind, input, pid: process.pid } });
      break;
    case "error":
      say({ type: "error", code: input.code, message: "the solver did not converge" });
      break;
    case "sleep":
      fs.writeFileSync(input.pidFile, String(process.pid));
      setInterval(() => undefined, 1000);
      break;
    case "flood": {
      const line = `${JSON.stringify({ type: "progress", message: "x".repeat(1000) })}\n`;
      const write = () => {
        while (process.stdout.write(line));
        process.stdout.once("drain", write);
      };
      write();
      break;
    }
    case "crash":
      process.stderr.write("Traceback: something broke\n");
      process.exit(3);
      break;
    case "wrapper": {
      const worker = spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);"], { stdio: "ignore" });
      fs.writeFileSync(input.pidFile, String(worker.pid));
      setInterval(() => undefined, 1000);
      break;
    }
    case "noise":
      process.stdout.write("loading library…\n");
      say({ type: "result", output: { ok: true } });
      break;
  }
});
