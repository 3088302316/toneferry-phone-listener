// 手机听筒本地服务：HTTPS 静态页 + 配置 API + 二维码 + WebSocket（放音代理 / 手机麦克风）
// 3089（HTTPS）对手机提供：播放页、/api/config、/api/qr.png、/audio（→ Toneferry 30880）、/mic（→ audiosink.exe）
const https = require('https');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const zlib = require('zlib');
const { spawn } = require('child_process');
const qrcode = require('./qrcode.js');

const ROOT = __dirname;
const PORT = Number(process.env.PORT || 3089);
const UPSTREAM_PORT = Number(process.env.TONEFERRY_PORT || 30880);
const PFX_PATH = process.env.PHONELISTENER_PFX || path.join(ROOT, 'cert', 'phonelistener.pfx');
const PFX_PASS = process.env.PHONELISTENER_PFX_PASS || 'phonelistener';
const SINK_EXE = process.env.PHONELISTENER_SINK || path.join(ROOT, 'audiosink.exe');
const SINK_DEVICE = process.env.PHONELISTENER_SINK_DEVICE || 'CABLE Input';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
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

// ---------------- 二维码 PNG（纯 JS：qrcode-generator + 自写灰度 PNG 编码） ----------------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}
function makeQrPng(text, scale) {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const count = qr.getModuleCount();
  const margin = 2;
  const size = (count + margin * 2) * scale;
  const stride = size + 1;
  const raw = Buffer.alloc(stride * size);
  for (let y = 0; y < size; y++) {
    const base = y * stride;
    raw[base] = 0;
    const my = Math.floor(y / scale) - margin;
    for (let x = 0; x < size; x++) {
      const mx = Math.floor(x / scale) - margin;
      const dark = mx >= 0 && my >= 0 && mx < count && my < count && qr.isDark(my, mx);
      raw[base + 1 + x] = dark ? 0 : 255;
    }
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

// ---------------- 诊断日志（ll/server.log） ----------------
const LOG_FILE = path.join(ROOT, 'server.log');
function log(msg) {
  try { fs.appendFileSync(LOG_FILE, new Date().toISOString() + ' ' + msg + '\n'); } catch (e) {}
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

function wsHandshake(req, socket) {
  const key = req.headers['sec-websocket-key'];
  if (!key) { socket.destroy(); return false; }
  socket.setNoDelay(true);
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\n' +
    'Connection: Upgrade\r\n' +
    'Sec-WebSocket-Accept: ' + wsAccept(key) + '\r\n\r\n'
  );
  return true;
}

// ---------------- HTTP 路由 ----------------
function handleHttp(req, res) {
  const urlPath = (req.url || '/').split('?')[0];

  if (urlPath === '/api/qr.png') {
    let text = '';
    try { text = new URL(req.url, 'https://localhost').searchParams.get('url') || ''; } catch (e) {}
    if (!text || text.length > 300) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('url required');
    }
    try {
      const png = makeQrPng(text, 6);
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
      return res.end(png);
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('qr error');
    }
  }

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
}

// ---------------- WebSocket：/audio → Toneferry ----------------
function handleAudioUpgrade(req, socket, head) {
  if (!wsHandshake(req, socket)) return;
  log('audio ws connected from ' + req.socket.remoteAddress);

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
  socket.on('data', (chunk) => {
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
  });
  socket.on('error', () => { try { upstream.close(); } catch (e) {} });
  socket.on('close', () => { try { upstream.close(); } catch (e) {} });
}

// ---------------- WebSocket：/mic ← 手机麦克风 PCM(int16 mono 48k) → audiosink.exe → 虚拟声卡 ----------------
function handleMicUpgrade(req, socket, head) {
  if (!wsHandshake(req, socket)) return;
  const remote = req.socket.remoteAddress;
  log('mic ws connected from ' + remote);
  let micBytes = 0;
  let micFrames = 0;

  let sink = null;
  let sinkReady = false;
  let pending = [];

  function status(obj) {
    sendWsFrame(socket, 1, Buffer.from(JSON.stringify(obj), 'utf8'));
  }

  try {
    sink = spawn(SINK_EXE, ['--device', SINK_DEVICE, '--rate', '48000', '--channels', '1', '--bits', '16'], { stdio: ['pipe', 'pipe', 'pipe'] });
  } catch (e) {
    status({ type: 'mic-status', ok: false, error: '启动 audiosink.exe 失败：' + e.message });
    try { socket.end(); } catch (e2) {}
    return;
  }

  let outBuf = '';
  sink.stdout.on('data', (d) => {
    outBuf += d.toString('utf8');
    let nl;
    while ((nl = outBuf.indexOf('\n')) >= 0) {
      const line = outBuf.slice(0, nl).trim();
      outBuf = outBuf.slice(nl + 1);
      if (line.indexOf('READY|') === 0) {
        sinkReady = true;
        log('mic sink READY: ' + line);
        status({ type: 'mic-status', ok: true, device: SINK_DEVICE });
        for (const b of pending) { try { sink.stdin.write(b); } catch (e) {} }
        pending = [];
      }
    }
  });
  let errBuf = '';
  sink.stderr.on('data', (d) => {
    errBuf += d.toString('utf8');
    if (errBuf.indexOf('DEVICE_NOT_FOUND') >= 0) {
      log('mic sink DEVICE_NOT_FOUND: ' + errBuf.trim());
      status({ type: 'mic-status', ok: false, error: '找不到虚拟音频设备「' + SINK_DEVICE + '」，请先安装 VB-Cable（重启后生效）' });
    } else if (errBuf.indexOf('OPEN_FAILED') >= 0) {
      status({ type: 'mic-status', ok: false, error: '打开虚拟音频设备失败（可能被其他程序独占）' });
    }
  });
  sink.on('error', () => { log('mic sink spawn error'); status({ type: 'mic-status', ok: false, error: '无法运行 audiosink.exe' }); });
  sink.on('exit', (code) => { log('mic sink exit code=' + code + ' bytes=' + micBytes + ' frames=' + micFrames); sinkReady = false; });
  sink.stdin.on('error', () => {});

  function closeSink() {
    if (!sink) return;
    const s = sink;
    sink = null;
    sinkReady = false;
    try { s.stdin.end(); } catch (e) {}
    setTimeout(() => { try { if (!s.killed) s.kill(); } catch (e) {} }, 1500);
  }

  let buf = head && head.length ? Buffer.from(head) : Buffer.alloc(0);
  socket.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      const f = parseWsFrame(buf);
      if (!f) break;
      buf = buf.subarray(f.total);
      if (f.opcode === 8) { try { socket.end(); } catch (e) {} return; }
      if (f.opcode === 9) { sendWsFrame(socket, 10, f.payload); continue; }
      if (f.opcode === 2) {
        micFrames++;
        micBytes += f.payload.length;
        if (sinkReady && sink) {
          try { sink.stdin.write(f.payload); } catch (e) {}
        } else if (pending.length < 30) {
          pending.push(f.payload);
        }
      }
    }
  });
  socket.on('error', () => {});
  socket.on('close', () => { log('mic ws closed from ' + remote + ' frames=' + micFrames + ' bytes=' + micBytes); closeSink(); });
}

// ---------------- 启动 HTTPS 服务 ----------------
let pfx;
try {
  pfx = fs.readFileSync(PFX_PATH);
} catch (e) {
  console.error('缺少 HTTPS 证书：' + PFX_PATH);
  console.error('请通过启动器 gui.ps1 启动（首次会自动生成自签证书）。');
  process.exit(1);
}

const server = https.createServer({ pfx, passphrase: PFX_PASS }, handleHttp);
server.on('upgrade', (req, socket, head) => {
  const urlPath = (req.url || '/').split('?')[0];
  if (urlPath === '/audio') return handleAudioUpgrade(req, socket, head);
  if (urlPath === '/mic') return handleMicUpgrade(req, socket, head);
  socket.end('HTTP/1.1 404 Not Found\r\n\r\n');
});
server.on('tlsClientError', () => {});
server.listen(PORT, '0.0.0.0', () => {
  log('server listening https :' + PORT);
  console.log('手机听筒服务已启动（HTTPS 端口 ' + PORT + '，默认目标缓冲 ' + targetMs + ' ms，音频上游 127.0.0.1:' + UPSTREAM_PORT + '）');
  for (const ip of lanIPs()) console.log('  手机访问: https://' + ip + ':' + PORT + '/');
});
