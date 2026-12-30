// A folder the browser gives access to (src/storage/folder.ts), in memory.

import type { FolderFileHandle, FolderHandle } from "../src/storage/folder.js";

/** The folder: its files by path, and each one written, in order. */
export function memoryFolder() {
  const files = new Map<string, Uint8Array>();
  const times = new Map<string, number>();
  const written: string[] = [];
  const missing = () => Object.assign(new Error("not there"), { name: "NotFoundError" });
  const fileAt = (at: string): FolderFileHandle => ({
    kind: "file",
    name: at.split("/").at(-1)!,
    getFile: async () => {
      const bytes = files.get(at)!;
      return { size: bytes.length, lastModified: times.get(at) ?? 0, arrayBuffer: async () => bytes.slice().buffer };
    },
    createWritable: async () => {
      let bytes = new Uint8Array();
      return {
        write: async (data) => void (bytes = data.slice()),
        close: async () => {
          files.set(at, bytes);
          times.set(at, written.push(at));
        },
      };
    },
  });
  const dirAt = (prefix: string): FolderHandle => ({
    kind: "directory",
    name: prefix,
    getDirectoryHandle: async (name) => dirAt(`${prefix}${name}/`),
    getFileHandle: async (name, options) => {
      if (!files.has(prefix + name)) {
        if (!options?.create) throw missing();
        files.set(prefix + name, new Uint8Array());
      }
      return fileAt(prefix + name);
    },
    removeEntry: async (name) => void files.delete(prefix + name),
    async *entries() {
      const inside = [...files.keys()].filter((f) => f.startsWith(prefix)).map((f) => f.slice(prefix.length));
      for (const name of new Set(inside.map((f) => f.split("/")[0]!))) yield [name, inside.includes(name) ? fileAt(prefix + name) : dirAt(`${prefix}${name}/`)];
    },
  });
  return { files, written, handle: dirAt("") };
}
