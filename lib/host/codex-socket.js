// Minimal RFC 6455 text client for Responses. Node's browser WebSocket API
// does not expose rejected upgrade statuses (notably 401 vs 426) to callers.
import { request as http } from "node:http";
import { request as https } from "node:https";
import { createHash, randomBytes } from "node:crypto";
import { isUtf8 } from "node:buffer";

const LIMIT = 16 * 1024 * 1024;
const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

export function connectCodex(url, headers, signal) {
  signal.throwIfAborted();
  const endpoint = new URL(url);
  if (!["https:", "http:"].includes(endpoint.protocol) || endpoint.username || endpoint.password) throw new Error("Invalid endpoint");
  const key = randomBytes(16).toString("base64");
  const fields = new Headers(headers);
  for (const name of [...fields.keys()]) {
    if (/^(?:sec-websocket-.*|host|accept|connection|upgrade|content-length|content-type|transfer-encoding|expect)$/i.test(name)) fields.delete(name);
  }
  fields.set("OpenAI-Beta", "responses_websockets=2026-02-06");
  const send = endpoint.protocol === "https:" ? https : http;
  return new Promise((resolve, reject) => {
    const req = send(endpoint, { method: "GET", agent: false, headers: {
      ...Object.fromEntries(fields), Connection: "Upgrade", Upgrade: "websocket",
      "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": key,
    } });
    const abort = () => req.destroy(new Error("Cancelled"));
    const timer = setTimeout(() => req.destroy(Object.assign(new Error("Handshake timeout"), { code: "ETIMEDOUT" })), 8000);
    function cleanup() {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
    }
    signal.addEventListener("abort", abort, { once: true });
    req.on("error", (err) => { cleanup(); reject(err); });
    req.once("response", (res) => {
      cleanup();
      res.destroy();
      reject(Object.assign(new Error("Upgrade rejected"), { status: res.statusCode }));
    });
    req.once("upgrade", (res, socket, head) => {
      cleanup();
      const h = res.headers;
      const accept = createHash("sha1").update(key + GUID).digest("base64");
      if (signal.aborted || res.statusCode !== 101 || h.upgrade?.toLowerCase() !== "websocket" ||
          !h.connection?.split(",").some((s) => s.trim().toLowerCase() === "upgrade") ||
          h["sec-websocket-accept"] !== accept || h["sec-websocket-extensions"] !== undefined || h["sec-websocket-protocol"] !== undefined) {
        socket.destroy();
        reject(new Error("Invalid upgrade"));
        return;
      }
      if (head.length) socket.unshift(head);
      resolve(channel(socket));
    });
    req.end();
  });
}

function masked(opcode, data) {
  const size = data.length;
  const offset = size < 126 ? 2 : size < 65536 ? 4 : 10;
  const wire = Buffer.allocUnsafe(offset + 4 + size);
  wire[0] = 0x80 | opcode;
  wire[1] = 0x80 | (offset === 2 ? size : offset === 4 ? 126 : 127);
  if (offset === 4) wire.writeUInt16BE(size, 2);
  if (offset === 10) wire.writeBigUInt64BE(BigInt(size), 2);
  const mask = randomBytes(4);
  mask.copy(wire, offset);
  for (let i = 0; i < size; i++) wire[offset + 4 + i] = data[i] ^ mask[i % 4];
  return wire;
}

// A connection carries at most one response at a time. Bound unread data as
// well as individual messages; let Node buffer partial reads, not string joins.
function channel(socket) {
  const queue = [];
  let waiter, frame, parts, closed = false, receiving = false;
  let queued = 0, length = 0;
  function close() {
    if (closed) return;
    closed = true;
    socket.destroy();
    waiter?.reject(new Error("WebSocket closed"));
  }
  function dispatch({ opcode, fin }, data) {
    if (opcode === 8) return close();
    if (opcode === 9) return void socket.write(masked(10, data));
    if (opcode === 10) return;
    if (!receiving || (parts ? opcode !== 0 : opcode !== 1)) return close();
    (parts ??= []).push(data);
    length += data.length;
    if (parts.length > 16384) return close();
    if (!fin) return;
    const text = parts.length === 1 ? parts[0] : Buffer.concat(parts, length);
    parts = undefined;
    length = 0;
    if (!isUtf8(text)) return close();
    if (waiter) {
      waiter.resolve(text);
      waiter = undefined;
    } else {
      queued += text.length;
      if (queued > LIMIT || queue.length >= 16384) return close();
      queue.push(text);
    }
  }
  // At EOF Node may return fewer than n bytes instead of null. Treat every
  // truncated header/length/body as a disconnect, never parse a short buffer.
  function exact(n) {
    const bytes = socket.read(n);
    if (!bytes || bytes.length === n) return bytes;
    close();
    return null;
  }
  function pump() {
    while (!closed) {
      if (!frame) {
        const h = exact(2);
        if (!h) return;
        const opcode = h[0] & 15, fin = !!(h[0] & 128), tag = h[1];
        if ((h[0] & 0x70) || tag >= 128 || (opcode >= 8 && (!fin || tag > 125))) return close();
        frame = { opcode, fin, tag, size: tag < 126 ? tag : undefined };
      }
      if (frame.size === undefined) {
        const wide = frame.tag === 127;
        const extra = exact(wide ? 8 : 2);
        if (!extra) return;
        frame.size = wide ? Number(extra.readBigUInt64BE()) : extra.readUInt16BE();
        if (frame.size < (wide ? 65536 : 126)) return close();
      }
      if (frame.opcode < 8 && frame.size + length > LIMIT) return close();
      const payload = frame.size ? exact(frame.size) : Buffer.alloc(0);
      if (!payload) return;
      dispatch(frame, payload);
      frame = undefined;
    }
  }
  socket.setNoDelay(true);
  socket.on("error", close).once("end", close).once("close", close).on("readable", pump);
  return {
    close,
    get ready() { return !closed && socket.writable && !receiving; },
    send(message) {
      if (!this.ready) throw new Error("Socket unavailable");
      receiving = true;
      socket.write(masked(1, Buffer.from(JSON.stringify(message))));
    },
    async read() {
      let data = queue.shift();
      if (data) queued -= data.length;
      else {
        if (closed) throw new Error("WebSocket closed");
        waiter = Promise.withResolvers();
        data = await waiter.promise;
      }
      return JSON.parse(data.toString("utf8"));
    },
    finish() {
      receiving = false;
      if (queue.length || parts || frame) close();
    },
  };
}
