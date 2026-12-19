// The server side of a WebSocket (RFC 6455) on Node's own modules, for GATE-LOCAL-BRIDGE
// (docs/plans/2026-12-18-agent-views.md, "The relay's transport"): what "the bridge's own framing" costs if the gate
// keeps design.md's WebSocket. Text and binary messages, fragments, ping, close; no extensions (no permessage-deflate),
// no subprotocols. A frame from the client must be masked (§5.1); a message past `maxMessageBytes` closes with 1009.

import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

export interface WsConnection {
  sendText(text: string): void;
  close(code?: number, reason?: string): void;
  onmessage: ((data: string | Buffer) => void) | null;
  /** Called once, whoever closed. */
  onclose: ((code: number) => void) | null;
}

/** Answers the upgrade (101) and frames the socket, or answers 400 and answers null for a request that is not one. */
export function acceptWebSocket(req: IncomingMessage, socket: Duplex, head: Buffer, maxMessageBytes: number): WsConnection | null {
  const key = req.headers["sec-websocket-key"];
  if (req.headers.upgrade?.toLowerCase() !== "websocket" || typeof key !== "string" || req.headers["sec-websocket-version"] !== "13") {
    socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
    return null;
  }
  const accept = createHash("sha1").update(key + GUID).digest("base64");
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);

  let buf: Buffer = head.length ? Buffer.from(head) : Buffer.alloc(0);
  let parts: Buffer[] = [];
  let partsBytes = 0;
  let partsOp = 0;
  let closed = false;

  const frame = (op: number, payload: Buffer): Buffer => {
    const n = payload.length;
    const header = n < 126 ? Buffer.from([0x80 | op, n]) : n < 65536 ? Buffer.alloc(4) : Buffer.alloc(10);
    if (n >= 126 && n < 65536) {
      header[0] = 0x80 | op;
      header[1] = 126;
      header.writeUInt16BE(n, 2);
    } else if (n >= 65536) {
      header[0] = 0x80 | op;
      header[1] = 127;
      header.writeBigUInt64BE(BigInt(n), 2);
    }
    return Buffer.concat([header, payload]);
  };

  const conn: WsConnection = {
    onmessage: null,
    onclose: null,
    sendText(text) {
      if (!closed) socket.write(frame(0x1, Buffer.from(text, "utf8")));
    },
    close(code = 1000, reason = "") {
      if (closed) return;
      const body = Buffer.alloc(2 + Buffer.byteLength(reason));
      body.writeUInt16BE(code, 0);
      body.write(reason, 2);
      socket.write(frame(0x8, body));
      finish(code);
      socket.end();
    },
  };

  const finish = (code: number) => {
    if (closed) return;
    closed = true;
    conn.onclose?.(code);
  };

  const parse = () => {
    while (!closed) {
      if (buf.length < 2) return;
      const b0 = buf[0]!, b1 = buf[1]!;
      const fin = (b0 & 0x80) !== 0;
      const op = b0 & 0x0f;
      if ((b1 & 0x80) === 0) return conn.close(1002, "client frames must be masked");
      let len = b1 & 0x7f;
      let at = 2;
      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
        at = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        const big = buf.readBigUInt64BE(2);
        if (big > BigInt(maxMessageBytes)) return conn.close(1009, "message too large");
        len = Number(big);
        at = 10;
      }
      if (len > maxMessageBytes || partsBytes + len > maxMessageBytes) return conn.close(1009, "message too large");
      if (buf.length < at + 4 + len) return;
      const mask = buf.subarray(at, at + 4);
      const payload = Buffer.from(buf.subarray(at + 4, at + 4 + len));
      for (let i = 0; i < payload.length; i++) payload[i]! ^= mask[i & 3]!;
      buf = buf.subarray(at + 4 + len);

      if (op === 0x8) {
        const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1005;
        if (!closed) socket.write(frame(0x8, payload.subarray(0, 2)));
        finish(code);
        socket.end();
        return;
      }
      if (op === 0x9) {
        socket.write(frame(0xa, payload));
        continue;
      }
      if (op === 0xa) continue;
      if (op !== 0x0 && op !== 0x1 && op !== 0x2) return conn.close(1002, `unknown opcode ${op}`);
      if (op !== 0x0) {
        if (parts.length) return conn.close(1002, "a new message inside a fragmented one");
        partsOp = op;
      } else if (!parts.length) return conn.close(1002, "a continuation without a message");
      parts.push(payload);
      partsBytes += payload.length;
      if (!fin) continue;
      const whole = Buffer.concat(parts);
      parts = [];
      partsBytes = 0;
      conn.onmessage?.(partsOp === 0x1 ? whole.toString("utf8") : whole);
    }
  };

  socket.on("data", (chunk: Buffer) => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    parse();
  });
  socket.on("close", () => finish(1006));
  socket.on("error", () => finish(1006));
  if (buf.length) queueMicrotask(parse);
  return conn;
}
