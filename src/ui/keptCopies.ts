// Where the copies of unsaved designs are kept (src/ui/autosave.ts): an IndexedDB database of the page's origin, which
// the browser and the desktop app both have. A copy is written in one transaction, so a page that ends in the middle
// leaves the copy as it was before; and what did not change (a STEP file of many megabytes) is not written again, as a
// zip would have it. The copy's description is a record of its own, so listing reads no design.

import type { SavedState } from "../storage/types";
import type { FolderPlace } from "./storage";
import { liveByLocks } from "./linkHandles";

/** Where Save writes the design: its local file, its folder, or its place in a StorageBackend. */
export type KeptPlace =
  | { readonly kind: "file"; readonly name: string; readonly handle: unknown }
  | ({ readonly kind: "folder" } & FolderPlace)
  | { readonly kind: "backend"; readonly saved: SavedState };

/** What is known of a copy without reading its design. */
export interface KeptCopy {
  readonly id: string;
  /** The page that keeps it (linkHandles.ts TAB): while that page lives, the copy is its own. */
  readonly page: string;
  readonly name: string;
  /** null: the design was never saved. */
  readonly place: KeptPlace | null;
  /** When the copy was written (ms since 1970). */
  readonly at: number;
  readonly steps: number;
  readonly revision: number;
  /** DocFile's, so that the recovered design still knows what its file holds. */
  readonly savedRevision: number;
  readonly changed: boolean;
  /** The linked files' handles its log names (linkHandles.ts), which are kept as long as the copy. */
  readonly handles: readonly string[];
}

/** The design of a copy: a Project in parts. */
export interface KeptDesign {
  /** What was known of the copy when this design was written: the list it was found by can be older. */
  readonly copy: KeptCopy;
  readonly manifest: Readonly<Record<string, unknown>>;
  readonly log: string;
  readonly files: ReadonlyMap<string, Uint8Array>;
}

export interface CopyStore {
  list(): Promise<readonly KeptCopy[]>;
  /** The copy's design, or null when it is gone. */
  read(id: string): Promise<KeptDesign | null>;
  /** Writes the copy in place of the one with its id: `put` are the files that are new or changed since, `drop` the names
   *  of those that went. All of it lands, or nothing does. */
  write(copy: KeptCopy, design: Pick<KeptDesign, "manifest" | "log">, put: ReadonlyMap<string, Uint8Array>, drop: readonly string[]): Promise<void>;
  remove(id: string): Promise<void>;
  /** The pages open now, or null when that can't be told. */
  livePages(): Promise<ReadonlySet<string> | null>;
}

const COPIES = "copies", DESIGNS = "designs", FILES = "files";
const ALL = [COPIES, DESIGNS, FILES];

/** Every file of copy `id`: their keys are [id, name], and an array sorts after every string. */
const filesOf = (id: string) => IDBKeyRange.bound([id], [id, []]);

/** The browser's store, or null where it has no IndexedDB or cannot tell which pages are open (Web Locks): another tab's
 *  open design would then be offered as a lost one. */
export function browserCopies(): CopyStore | null {
  const g = globalThis as { indexedDB?: IDBFactory; navigator?: { locks?: unknown } };
  const idb = g.indexedDB;
  if (!idb || !g.navigator?.locks) return null;
  let db: Promise<IDBDatabase> | null = null;
  const open = () =>
    (db ??= new Promise<IDBDatabase>((resolve, reject) => {
      const r = idb.open("nuocad-unsaved", 1);
      r.onupgradeneeded = () => ALL.forEach((s) => r.result.createObjectStore(s));
      r.onsuccess = () => {
        // A connection the browser ends (the site's data cleared) is opened again at the next use.
        r.result.onclose = () => (db = null);
        r.result.onversionchange = () => (r.result.close(), (db = null));
        resolve(r.result);
      };
      r.onerror = () => reject(r.error);
    }).catch((e: unknown) => {
      db = null;
      throw e;
    }));
  /** Runs `work` in one transaction and answers what it gave once all of it is done. */
  const transact = async <T>(mode: IDBTransactionMode, work: (store: (name: string) => IDBObjectStore) => () => T): Promise<T> => {
    const d = await open();
    return new Promise<T>((resolve, reject) => {
      const tx = d.transaction(ALL, mode);
      let result: () => T;
      tx.oncomplete = () => resolve(result());
      tx.onabort = () => reject(tx.error ?? new Error("the browser stopped writing"));
      try {
        result = work((name) => tx.objectStore(name));
      } catch (e) {
        // A value that cannot be stored: nothing of the transaction may land.
        reject(e);
        tx.abort();
      }
    });
  };
  return {
    list: () =>
      transact("readonly", (s) => {
        const r = s(COPIES).getAll() as IDBRequest<KeptCopy[]>;
        return () => r.result;
      }),
    read: (id) =>
      transact("readonly", (s) => {
        const copy = s(COPIES).get(id) as IDBRequest<KeptCopy | undefined>;
        const design = s(DESIGNS).get(id) as IDBRequest<Pick<KeptDesign, "manifest" | "log"> | undefined>;
        const names = s(FILES).getAllKeys(filesOf(id)) as unknown as IDBRequest<[string, string][]>;
        const bytes = s(FILES).getAll(filesOf(id)) as IDBRequest<Uint8Array[]>;
        return () => (copy.result && design.result ? { ...design.result, copy: copy.result, files: new Map(names.result.map(([, name], i) => [name, bytes.result[i]!])) } : null);
      }),
    write: (copy, design, put, drop) =>
      transact("readwrite", (s) => {
        s(COPIES).put(copy, copy.id);
        s(DESIGNS).put({ manifest: design.manifest, log: design.log }, copy.id);
        for (const [name, bytes] of put) s(FILES).put(bytes, [copy.id, name]);
        for (const name of drop) s(FILES).delete([copy.id, name]);
        return () => undefined;
      }),
    remove: (id) =>
      transact("readwrite", (s) => {
        s(COPIES).delete(id);
        s(DESIGNS).delete(id);
        s(FILES).delete(filesOf(id));
        return () => undefined;
      }),
    livePages: liveByLocks,
  };
}
