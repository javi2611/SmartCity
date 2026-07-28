// Servidor común a los cuatro sistemas.
// Sirve el HMI estático, publica telemetría por WebSocket y se conecta al bus
// para la parada de emergencia global. Cero dependencias externas.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { attachWS, wsConnect } from './ws.js';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
};

export function startServer({ engine, appDir, port, uiDir, busUrl }) {
  const roots = [
    { prefix: '/ui/', dir: uiDir },
    { prefix: '/protocol/', dir: path.join(uiDir, '..', 'protocol') },
    { prefix: '/', dir: appDir },
  ];

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    let p = decodeURIComponent(url.pathname);

    if (p === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, sys: engine.sys, seq: engine.seq, mode: engine.mode }));
    }

    for (const r of roots) {
      if (!p.startsWith(r.prefix)) continue;
      let rel = p.slice(r.prefix.length) || 'index.html';
      if (rel.endsWith('/')) rel += 'index.html';
      const file = path.join(r.dir, rel);
      if (!file.startsWith(path.resolve(r.dir))) break;
      if (fs.existsSync(file) && fs.statSync(file).isFile()) {
        res.writeHead(200, {
          'content-type': MIME[path.extname(file)] ?? 'application/octet-stream',
          'cache-control': 'no-cache',
        });
        return fs.createReadStream(file).pipe(res);
      }
    }
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('404');
  });

  // --- WebSocket de telemetría ---
  const clients = new Set();
  attachWS(server, (ws) => {
    clients.add(ws);
    ws.sendJSON(engine.catalogMessage());
    ws.on('message', (raw) => {
      let m;
      try { m = JSON.parse(raw); } catch { return; }
      handleCommand(m, ws);
    });
    ws.on('close', () => clients.delete(ws));
  });

  engine.onFrame((frame) => {
    const s = JSON.stringify(frame);
    for (const c of clients) c.send(s);
  });

  // --- Bus (parada de emergencia global) ---
  let bus = null;
  const busSend = (obj) => { try { bus?.conn?.sendJSON(obj); } catch { /* bus caído */ } };

  function connectBus() {
    if (!busUrl) return;
    bus = wsConnect(busUrl, {
      onOpen: (c) => {
        c.sendJSON({ t: 'sub', topic: 'maqueta/cmd/#' });
        c.sendJSON({ t: 'hello', sys: engine.sys });
        console.log(`[${engine.sys}] bus conectado`);
      },
      onMessage: (raw) => {
        let m; try { m = JSON.parse(raw); } catch { return; }
        if (m.t !== 'msg') return;
        // payload nulo = limpieza del retenido tras un rearme, no una orden nueva.
        // Sin esta distinción, rearmar un sistema vuelve a disparar los otros tres.
        if (m.topic === 'maqueta/cmd/estop' && m.payload) engine.trip(m.payload.source ?? 'bus');
        if (m.topic === 'maqueta/cmd/scenario' && m.payload?.sys === engine.sys) {
          engine.setScenario(m.payload.name);
        }
      },
      onClose: () => { bus = null; setTimeout(connectBus, 3000); },
    });
  }
  connectBus();

  function handleCommand(m, ws) {
    if (m.t !== 'cmd') return;
    let ok = true, why = '';
    switch (m.action) {
      case 'estop':
        engine.trip('hmi');
        busSend({ t: 'pub', topic: 'maqueta/cmd/estop', retain: true, payload: { source: engine.sys, ts: Date.now() } });
        break;
      case 'reset':
        engine.reset();
        busSend({ t: 'pub', topic: 'maqueta/cmd/estop', retain: true, payload: null });
        break;
      case 'ack':
        engine.ack(m.target ?? '*');
        break;
      case 'scenario':
        engine.setScenario(m.target);
        break;
      default:
        ok = false; why = 'acción desconocida';
    }
    ws.sendJSON({ t: 'ack', req: m.req, ok, why });
  }

  server.listen(port, () => {
    console.log(`[${engine.sys}] HMI en http://0.0.0.0:${port}`);
  });
  engine.start();
  return server;
}

export function dirOf(metaUrl) {
  return path.dirname(fileURLToPath(metaUrl));
}
