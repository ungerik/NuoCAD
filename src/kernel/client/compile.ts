// SPDX-License-Identifier: MIT OR Apache-2.0
//
// Gets a WebAssembly file and compiles it, in a browser, a worker, Node or Bun.

/** The compiled file at `from`: an address, and under Node or Bun a path or a file: address too. A download that fails or
 *  breaks off is asked for once more: nothing works without it until the page is loaded again. */
export async function compileWasm(from: string | URL): Promise<WebAssembly.Module> {
  const url = String(from);
  if (isNode() && !/^(https?|data|blob):/i.test(url)) return WebAssembly.compile(await readFile(from));
  try {
    return await download(url);
  } catch {
    return download(url);
  }
}

/** Compiled while it downloads. A host that serves .wasm under another content type, or this one with a parameter, both of
 *  which a streaming compile refuses, has it compiled from its bytes. */
async function download(url: string): Promise<WebAssembly.Module> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  const streams = response.headers.get("content-type")?.toLowerCase() === "application/wasm";
  return streams ? WebAssembly.compileStreaming(response) : WebAssembly.compile(await response.arrayBuffer());
}

function isNode(): boolean {
  const { process } = globalThis as { process?: { versions?: { node?: string }; type?: string } };
  // Electron's page has a `process` too when its host gives it one; it loads as a page does.
  return process?.versions?.node !== undefined && process.type !== "renderer" && process.type !== "worker";
}

async function readFile(from: string | URL): Promise<Uint8Array<ArrayBuffer>> {
  // The name is not written into the import, so that a page's bundler does not look for the module.
  const name = "node:fs/promises";
  const fs = (await import(/* @vite-ignore */ /* webpackIgnore: true */ name)) as { readFile(file: string | URL): Promise<Uint8Array<ArrayBuffer>> };
  return fs.readFile(typeof from === "string" && from.startsWith("file:") ? new URL(from) : from);
}
