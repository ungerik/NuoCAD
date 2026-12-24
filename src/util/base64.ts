// Bytes as standard base64 and back, in a browser, a worker and Node alike (btoa and atob, not Buffer). No imports.

/** Bytes as standard base64 (padded), in chunks so a large file is not one huge argument list. */
export function toBase64(bytes: Uint8Array): string {
  const parts: string[] = [];
  const CHUNK = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
    if (binary.length >= 0x300000) {
      // Flush on a multiple of 3 bytes so the pieces join into one valid base64 text.
      const cut = binary.length - (binary.length % 3);
      parts.push(btoa(binary.slice(0, cut)));
      binary = binary.slice(cut);
    }
  }
  parts.push(btoa(binary));
  return parts.join("");
}

/** Standard base64 back to bytes. */
export function fromBase64(text: string): Uint8Array {
  const binary = atob(text);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}
