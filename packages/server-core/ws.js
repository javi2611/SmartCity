// WebSocket RFC 6455 — implementación mínima, cero dependencias.
// Soporta texto, ping/pong, cierre y fragmentación. Suficiente para telemetría.
import crypto from 'node:crypto';
import net from 'node:net';
import { EventEmitter } from 'node:events';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

export class WSConn extends EventEmitter {
  constructor(sock) {
    super();
    this.sock = sock;
    this.buf = Buffer.alloc(0);
    this.frag = [];
    this.fragOp = 0;
    this.alive = true;
    sock.on('data', (d) => {
      this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
      try { this._parse(); } catch { this.destroy(); }
    });
    sock.on('close', () => this._dead());
    sock.on('error', () => this._dead());
    this._ping = setInterval(() => this._frame(0x9, Buffer.alloc(0)), 20000);
  }

  _dead() {
    if (!this.alive) return;
    this.alive = false;
    clearInterval(this._ping);
    this.emit('close');
  }

  _parse() {
    for (;;) {
      const b = this.buf;
      if (b.length < 2) return;
      const fin = (b[0] & 0x80) !== 0;
      const op = b[0] & 0x0f;
      const masked = (b[1] & 0x80) !== 0;
      let len = b[1] & 0x7f;
      let off = 2;
      if (len === 126) { if (b.length < 4) return; len = b.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (b.length < 10) return; len = Number(b.readBigUInt64BE(2)); off = 10; }
      let mask = null;
      if (masked) { if (b.length < off + 4) return; mask = b.subarray(off, off + 4); off += 4; }
      if (b.length < off + len) return;
      const payload = Buffer.from(b.subarray(off, off + len));
      if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      this.buf = b.subarray(off + len);

      if (op === 0x8) { this.destroy(); return; }
      if (op === 0x9) { this._frame(0xa, payload); continue; }
      if (op === 0xa) continue;
      if (op === 0x0) this.frag.push(payload);
      else { this.frag = [payload]; this.fragOp = op; }
      if (fin) {
        const full = this.frag.length === 1 ? this.frag[0] : Buffer.concat(this.frag);
        this.frag = [];
        if (this.fragOp === 0x1) this.emit('message', full.toString('utf8'));
      }
    }
  }

  _frame(op, payload) {
    if (!this.alive) return;
    const n = payload.length;
    let head;
    if (n < 126) { head = Buffer.alloc(2); head[1] = n; }
    else if (n < 65536) { head = Buffer.alloc(4); head[1] = 126; head.writeUInt16BE(n, 2); }
    else { head = Buffer.alloc(10); head[1] = 127; head.writeBigUInt64BE(BigInt(n), 2); }
    head[0] = 0x80 | op;
    try { this.sock.write(Buffer.concat([head, payload])); } catch { this.destroy(); }
  }

  send(str) { this._frame(0x1, Buffer.from(str, 'utf8')); }
  sendJSON(obj) { this.send(JSON.stringify(obj)); }
  destroy() { try { this.sock.destroy(); } catch { /* noop */ } this._dead(); }
}

/** Monta un servidor WebSocket sobre un http.Server existente. */
export function attachWS(server, onConnection) {
  server.on('upgrade', (req, sock) => {
    const key = req.headers['sec-websocket-key'];
    if (!key) return sock.destroy();
    const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
    sock.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
    );
    sock.setNoDelay(true);
    onConnection(new WSConn(sock), req);
  });
}

/** Cliente WebSocket mínimo (para que los contenedores hablen con el bus). */
export function wsConnect(url, { onOpen, onMessage, onClose } = {}) {
  const u = new URL(url);
  const key = crypto.randomBytes(16).toString('base64');
  const sock = net.connect({ host: u.hostname, port: Number(u.port || 80) });
  let upgraded = false;
  let conn = null;
  sock.on('connect', () => {
    sock.write(
      `GET ${u.pathname || '/'} HTTP/1.1\r\nHost: ${u.host}\r\nUpgrade: websocket\r\n` +
      `Connection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`
    );
  });
  const onData = (d) => {
    if (upgraded) return;
    const s = d.toString('latin1');
    const i = s.indexOf('\r\n\r\n');
    if (i < 0) return;
    upgraded = true;
    sock.removeListener('data', onData);
    const rest = d.subarray(i + 4);
    conn = new WSConn(sock);
    if (onMessage) conn.on('message', onMessage);
    if (onClose) conn.on('close', onClose);
    if (rest.length) sock.emit('data', rest);
    if (onOpen) onOpen(conn);
  };
  sock.on('data', onData);
  sock.on('error', () => { if (onClose) onClose(); });
  return { close: () => sock.destroy(), get conn() { return conn; } };
}
