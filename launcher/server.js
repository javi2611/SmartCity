// Lanzador: índice táctil de los cuatro HMI. Útil cuando una sola Raspberry
// muestra los cuatro sistemas, o como página de entrada desde otro equipo.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
const PORT = Number(process.env.PORT ?? 8080);
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript' };

http.createServer((req, res) => {
  const p = req.url === '/' ? '/index.html' : req.url.split('?')[0];
  const f = path.join(dir, p);
  if (f.startsWith(dir) && fs.existsSync(f) && fs.statSync(f).isFile()) {
    res.writeHead(200, { 'content-type': MIME[path.extname(f)] ?? 'text/plain' });
    return fs.createReadStream(f).pipe(res);
  }
  res.writeHead(404); res.end('404');
}).listen(PORT, () => console.log(`[launcher] :${PORT}`));
