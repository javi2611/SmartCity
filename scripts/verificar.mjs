// Prueba integral en un solo proceso: arranca los cuatro sistemas + bus en memoria,
// verifica telemetria, parada global y rearme.
import { spawn } from 'node:child_process';
import { wsConnect } from '../packages/server-core/ws.js';
const R = new URL('..', import.meta.url).pathname;
const kids = [];
const run = (f, env) => kids.push(spawn('node', [f], { cwd: R, env: { ...process.env, ...env }, stdio: 'ignore' }));
run('services/bus/server.js', { PORT: 9001 });
const SIS = { electrico: 8081, gas: 8082, agua: 8083, telecom: 8084 };
const wait = ms => new Promise(r => setTimeout(r, ms));
await wait(700);
for (const [n, p] of Object.entries(SIS)) run(`apps/${n}/index.js`, { PORT: p, BUS_URL: 'ws://localhost:9001' });
await wait(1200);
const last = {}, conns = {};
for (const [n, p] of Object.entries(SIS))
  conns[n] = wsConnect(`ws://localhost:${p}/ws`, { onMessage: r => { const m = JSON.parse(r); if (m.t === 'frame') last[n] = m; } });
const show = t => console.log(t.padEnd(24) + Object.keys(SIS).map(n => `${n}=${last[n] ? (last[n].estop >= 0 ? 'PARADA/f' + last[n].estop : last[n].state) : '?'}`).join('  '));
await wait(1200); show('inicial:');
conns.agua.conn.sendJSON({ t: 'cmd', action: 'estop' });
await wait(400); show('parada +0,4 s:');
await wait(4600); show('parada +5 s:');
for (const n of Object.keys(SIS)) conns[n].conn.sendJSON({ t: 'cmd', action: 'reset' });
await wait(1500); show('tras rearme:');
await wait(9000); show('recuperado +10 s:');
console.log('\nalarmas activas por sistema:');
for (const n of Object.keys(SIS)) console.log('  '+n.padEnd(10), last[n].alarms.filter(a=>!a.cleared).map(a=>'P'+a.prio+' '+a.msg).join(' | ')||'ninguna');
console.log('\ntamaño de trama:', Object.keys(SIS).map(n=>n+' '+JSON.stringify(last[n]).length+'B').join('  '));
for (const k of kids) k.kill();
process.exit(0);
