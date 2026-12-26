// Localhost loopback CPA fixture for tests: HTTP POST/SSE and zero-dependency RFC 6455
// WebSocket upgrade/framing on Node built-ins only. Never contacts or proxies real upstreams.

import { createServer, STATUS_CODES } from "node:http";
import { createHash } from "node:crypto";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const DEFAULT_SSE = 'data: {"type":"response.completed","response":{"status":"completed","output":[]}}\n\n';

function parseBody(text) {
  try { return JSON.parse(text); } catch { return text; }
}

function encodeFrame(opcode, payload) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), "utf8");
  const len = data.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x80 | opcode, len]);
  } else if (len <= 0xffff) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, data]);
}

// User callback errors must fail the test (never swallowed); clean up first so clients do not hang.
function runHook(fn, args, onError) {
  if (typeof fn !== "function") return undefined;
  try {
    const out = fn(...args);
    if (out && typeof out.then === "function") {
      return Promise.resolve(out).catch((err) => { onError(); throw err; });
    }
    return out;
  } catch (err) {
    onError();
    throw err;
  }
}

export async function codexLoopback(t, { reject, onCreate, onPost } = {}) {
  const upgrades = [];
  const frames = [];
  const posts = [];
  const peers = [];
  const sockets = new Set();

  const server = createServer(async (req, res) => {
    if (req.method !== "POST") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
      return;
    }
    const chunks = [];
    try {
      for await (const chunk of req) chunks.push(chunk);
    } catch {
      res.destroy();
      return;
    }
    const body = parseBody(Buffer.concat(chunks).toString("utf8"));
    posts.push({ url: req.url, headers: req.headers, body });
    if (!onPost) {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
      res.end(DEFAULT_SSE);
      return;
    }
    runHook(onPost, [res, body], () => res.destroy());
  });

  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    socket.on("close", () => sockets.delete(socket));
  });
  server.on("clientError", (_err, socket) => socket.destroy());

  server.on("upgrade", (req, socket, head) => {
    socket.on("error", () => {});
    upgrades.push({ url: req.url, headers: req.headers });
    const status = runHook(reject, [req, upgrades.length - 1], () => socket.destroy()) || 0;
    if (status) {
      socket.end(`HTTP/1.1 ${status} ${STATUS_CODES[status] || "Error"}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
      return;
    }
    const key = req.headers["sec-websocket-key"];
    if (!key) {
      socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    const accept = createHash("sha1").update(key + WS_GUID).digest("base64");
    const lines = [
      "HTTP/1.1 101 Switching Protocols",
      "Upgrade: websocket",
      "Connection: Upgrade",
      `Sec-WebSocket-Accept: ${accept}`,
    ];
    const offered = req.headers["sec-websocket-protocol"];
    if (offered) lines.push(`Sec-WebSocket-Protocol: ${String(offered).split(",")[0].trim()}`);
    socket.write(lines.join("\r\n") + "\r\n\r\n");

    let closed = false;
    const writeRaw = (frame) => (closed || socket.destroyed ? false : socket.write(frame));
    const close = () => { closed = true; socket.destroy(); };
    const peer = {
      send: (event) => writeRaw(encodeFrame(0x1, Buffer.from(JSON.stringify(event), "utf8"))),
      sendText: (raw) => writeRaw(encodeFrame(0x1, Buffer.from(String(raw), "utf8"))),
      sendRaw: writeRaw,
      pong: Promise.withResolvers(),
      close,
    };
    peers.push(peer);

    let buf = Buffer.alloc(0);
    let fragOpcode = 0;
    let fragParts = [];
    const deliverText = (data) => {
      const body = parseBody(data.toString("utf8"));
      frames.push({ peer, body });
      runHook(onCreate, [peer, body], close);
    };
    const onData = (chunk) => {
      if (closed) return;
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
      while (!closed && buf.length >= 2) {
        const b0 = buf[0];
        const b1 = buf[1];
        const fin = (b0 & 0x80) !== 0;
        const opcode = b0 & 0x0f;
        const masked = (b1 & 0x80) !== 0;
        if (!masked) { close(); throw new Error("Client sent an unmasked frame"); }
        let len = b1 & 0x7f;
        let offset = 2;
        if (len === 126) {
          if (buf.length < 4) break;
          len = buf.readUInt16BE(2);
          offset = 4;
        } else if (len === 127) {
          if (buf.length < 10) break;
          const big = buf.readBigUInt64BE(2);
          if (big > BigInt(Number.MAX_SAFE_INTEGER)) { close(); return; }
          len = Number(big);
          offset = 10;
        }
        const maskOffset = offset;
        if (masked) offset += 4;
        if (buf.length < offset + len) break;
        const payload = Buffer.from(buf.subarray(offset, offset + len));
        if (masked) {
          const mask = buf.subarray(maskOffset, maskOffset + 4);
          for (let i = 0; i < len; i++) payload[i] ^= mask[i & 3];
        }
        buf = buf.subarray(offset + len);

        if (opcode === 0x8) {
          writeRaw(encodeFrame(0x8, payload.subarray(0, 125)));
          closed = true;
          socket.end();
          break;
        }
        if (opcode === 0x9) { writeRaw(encodeFrame(0xa, payload)); continue; }
        if (opcode === 0xa) { peer.pong.resolve(payload); continue; }
        if (opcode === 0x1 || opcode === 0x2) {
          fragOpcode = opcode;
          fragParts = [payload];
        } else if (opcode === 0x0 && fragParts.length) {
          fragParts.push(payload);
        }
        if (fin && fragParts.length) {
          const message = Buffer.concat(fragParts);
          const kind = fragOpcode;
          fragOpcode = 0;
          fragParts = [];
          if (kind === 0x1) deliverText(message);
        }
      }
    };
    socket.on("data", onData);
    socket.on("close", () => { closed = true; });
    if (head && head.length) onData(head);
  });

  await new Promise((resolve, rejectListen) => {
    const onError = (err) => rejectListen(err);
    server.once("error", onError);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", onError);
      resolve();
    });
  });
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    sockets.clear();
    server.closeAllConnections?.();
    return new Promise((resolve) => server.close(() => resolve()));
  });

  return { root: `http://127.0.0.1:${server.address().port}`, upgrades, frames, posts, peers };
}
