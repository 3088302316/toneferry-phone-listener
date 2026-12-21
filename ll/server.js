// 静态页 + 延迟配置 + WebSocket 反向代理（3089 → Toneferry 内部端口 30880）
// 手机只访问 3089：页面、接口和音频流同源，3088 不再使用
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const ROOT = __dirname;
const PORT = Number(process.env.PORT || 3089);
const UPSTREAM_PORT = Number(process.env.TONEFERRY_PORT || 30880);
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8'
};

let targetMs = Number(process.env.TARGET_MS || 20);
function clampTarget(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Math.min(500, Math.max(10, Math.round(n)));
}

function lanIPs() {
  const out = [];
  const ifs = os.networkInterfaces();
  for (const name of Object.keys(ifs)) {
    for (const addr of ifs[name] || []) {
      if (addr.family === 'IPv4' && !addr.internal) out.push(addr.address);
    }
  }
  return out;
}

function sendJson(res, obj, code) {
  const body = JSON.stringify(obj);
  res.writeHead(code || 200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type'
  });
  res.end(body);
}

// ---------------- 最小 WebSocket 帧处理（服务端 → 浏览器） ----------------
function wsAccept(key) {
  return crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
}

function sendWsFrame(sock, opcode, payload) {
  if (sock.destroyed || !sock.writable) return;
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  header[0] = 0x80 | opcode;
  try { sock.write(Buffer.concat([header, payload])); } catch (e) {}
}

function parseWsFrame(buf) {
  if (buf.length < 2) return null;
  const b0 = buf[0], b1 = buf[1];
  const opcode = b0 & 0x0f;
  const masked = (b1 & 0x80) !== 0;
  let len = b1 & 0x7f;
  let off = 2;
  if (len === 126) {
    if (buf.length < 4) return null;
    len = buf.readUInt16BE(2);
    off = 4;
  } else if (len === 127) {
    if (buf.length < 10) return null;
    len = Number(buf.readBigUInt64BE(2));
    off = 10;
  }
  const maskLen = masked ? 4 : 0;
  if (buf.length < off + maskLen + len) return null;
  let payload = buf.subarray(off + maskLen, off + maskLen + len);
  if (masked) {
    const mask = buf.subarray(off, off + 4);
    payload = Buffer.from(payload);
    for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
  }
  return { opcode, payload: Buffer.from(payload), total: off + maskLen + len };
}

// ---------------- HTTP ----------------
const server = http.createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0];

  if (urlPath === '/api/config') {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type'
      });
      return res.end();
    }
    if (req.method === 'POST') {
      let body = '';
      req.on('data', (c) => { body += c; if (body.length > 4096) req.destroy(); });
      req.on('end', () => {
        let ms = null;
        try { ms = clampTarget(JSON.parse(body || '{}').targetMs); } catch (e) { ms = null; }
        if (ms === null) return sendJson(res, { error: 'targetMs 必须是 10~500 的数字' }, 400);
        targetMs = ms;
        console.log('目标缓冲已设为 ' + targetMs + ' ms');
        sendJson(res, { targetMs });
      });
      return;
    }
    return sendJson(res, { targetMs });
  }

  let rel = decodeURIComponent(urlPath);
  if (rel === '/') rel = '/player.html';
  const file = path.join(ROOT, path.normalize(rel).replace(/^(\.\.[\/\\])+/, ''));
  if (!file.startsWith(ROOT)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('forbidden');
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('not found');
    }
    res.writeHead(200, {
      'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-store'
    });
    res.end(data);
  });
});

// ---------------- WebSocket 代理：/audio → ws://127.0.0.1:UPSTREAM_PORT/audio ----------------
server.on('upgrade', (req, socket, head) => {
  const urlPath = (req.url || '/').split('?')[0];
  if (urlPath !== '/audio') {
    socket.end('HTTP/1.1 404 Not Found\r\n\r\n');
    return;
  }
  const key = req.headers['sec-websocket-key'];
  if (!key) { socket.destroy(); return; }

  socket.setNoDelay(true);
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\n' +
    'Connection: Upgrade\r\n' +
    'Sec-WebSocket-Accept: ' + wsAccept(key) + '\r\n\r\n'
  );

  let upstream;
  try {
    upstream = new WebSocket('ws://127.0.0.1:' + UPSTREAM_PORT + '/audio');
  } catch (e) {
    socket.end();
    return;
  }
  upstream.binaryType = 'arraybuffer';

  upstream.onmessage = (ev) => {
    const data = ev.data;
    if (typeof data === 'string') {
      sendWsFrame(socket, 1, Buffer.from(data, 'utf8'));
    } else if (data instanceof ArrayBuffer) {
      sendWsFrame(socket, 2, Buffer.from(data));
    } else if (data && data.buffer) {
      sendWsFrame(socket, 2, Buffer.from(data.buffer, data.byteOffset, data.byteLength));
    }
  };
  upstream.onerror = () => { try { socket.end(); } catch (e) {} };
  upstream.onclose = () => {
    try { sendWsFrame(socket, 8, Buffer.from([0x03, 0xe8])); } catch (e) {}
    try { socket.end(); } catch (e) {}
  };

  let buf = head && head.length ? Buffer.from(head) : Buffer.alloc(0);
  const handle = (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      const f = parseWsFrame(buf);
      if (!f) break;
      buf = buf.subarray(f.total);
      if (f.opcode === 8) { try { upstream.close(); } catch (e) {} try { socket.end(); } catch (e) {} return; }
      if (f.opcode === 9) { sendWsFrame(socket, 10, f.payload); continue; }
      if (f.opcode === 1 || f.opcode === 2) {
        if (upstream.readyState === 1) {
          try { upstream.send(f.opcode === 1 ? f.payload.toString('utf8') : f.payload); } catch (e) {}
        }
      }
    }
  };
  if (buf.length) handle(Buffer.alloc(0));
  socket.on('data', handle);
  socket.on('error', () => { try { upstream.close(); } catch (e) {} });
  socket.on('close', () => { try { upstream.close(); } catch (e) {} });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('低延迟听筒已启动（端口 ' + PORT + '，默认目标缓冲 ' + targetMs + ' ms，音频上游 127.0.0.1:' + UPSTREAM_PORT + '）');
  for (const ip of lanIPs()) console.log('  手机访问: http://' + ip + ':' + PORT + '/');
});
