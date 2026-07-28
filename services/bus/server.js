// Bus de la maqueta: pub/sub con retención, semántica de tópicos tipo MQTT.
// Es lo que permite que la parada de emergencia apague los cuatro sistemas.
// Sustituible por Mosquitto sin tocar los contenedores de sistema (ver docs).

import http from 'node:http';
import { attachWS } from '../../packages/server-core/ws.js';

const PORT = Number(process.env.PORT ?? 9001);
const retained = new Map();   // topic -> payload
const subs = new Map();       // conn -> Set<pattern>

const matches = (pattern, topic) =>
  pattern === topic ||
  (pattern.endsWith('#') && topic.startsWith(pattern.slice(0, -1)));

const server = http.createServer((req, res) => {
  if (req.url === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, clients: subs.size, retained: retained.size }));
  }
  res.writeHead(404); res.end();
});

attachWS(server, (ws) => {
  subs.set(ws, new Set());

  ws.on('message', (raw) => {
    let m; try { m = JSON.parse(raw); } catch { return; }

    if (m.t === 'sub') {
      subs.get(ws).add(m.topic);
      // entrega inmediata de retenidos que calcen
      for (const [topic, payload] of retained) {
        if (payload != null && matches(m.topic, topic)) ws.sendJSON({ t: 'msg', topic, payload });
      }
    }

    if (m.t === 'pub') {
      if (m.retain) {
        if (m.payload == null) retained.delete(m.topic);
        else retained.set(m.topic, m.payload);
      }
      const out = JSON.stringify({ t: 'msg', topic: m.topic, payload: m.payload });
      for (const [conn, pats] of subs) {
        for (const p of pats) {
          if (matches(p, m.topic)) { conn.send(out); break; }
        }
      }
      console.log(`[bus] ${m.topic}`, JSON.stringify(m.payload));
    }
  });

  ws.on('close', () => subs.delete(ws));
});

server.listen(PORT, () => console.log(`[bus] escuchando en :${PORT}`));
