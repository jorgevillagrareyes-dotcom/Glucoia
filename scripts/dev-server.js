// Servidor local para probar sin Vercel:
//   MOCK=1 STORE=memory APP_PIN=1234 CRON_SECRET=prueba npm run dev
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../public/', import.meta.url));
const handlers = {
  '/api/glucose': (await import('../api/glucose.js')).default,
  '/api/analyze': (await import('../api/analyze.js')).default,
  '/api/sync': (await import('../api/sync.js')).default,
  '/api/push': (await import('../api/push.js')).default,
  '/api/cron': (await import('../api/cron.js')).default,
  '/api/food': (await import('../api/food.js')).default,
  '/api/backup': (await import('../api/backup.js')).default,
  '/api/weekly': (await import('../api/weekly.js')).default,
  '/api/trends': (await import('../api/trends.js')).default,
  '/api/log': (await import('../api/log.js')).default,
  '/api/widget': (await import('../api/widget.js')).default,
};
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png' };

function shim(res) {
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (o) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(o)); return res; };
  res.send = (b) => { res.end(typeof b === 'string' ? b : JSON.stringify(b)); return res; };
  return res;
}

createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const h = handlers[url.pathname];
  if (h) {
    let raw = '';
    for await (const c of req) raw += c;
    try { req.body = raw ? JSON.parse(raw) : {}; } catch { req.body = {}; }
    return h(req, shim(res));
  }
  const file = normalize(join(root, url.pathname === '/' ? 'index.html' : url.pathname));
  if (!file.startsWith(root)) { res.statusCode = 403; return res.end(); }
  try {
    const data = await readFile(file);
    res.setHeader('content-type', TYPES[extname(file)] || 'application/octet-stream');
    res.end(data);
  } catch { res.statusCode = 404; res.end('No encontrado'); }
}).listen(process.env.PORT || 3000, () => console.log(`GlucoIA en http://localhost:${process.env.PORT || 3000}`));
