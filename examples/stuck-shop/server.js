// A tiny shop: one page and one API. Start it with `npm start`, then open http://localhost:3000
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(fileURLToPath(new URL('.', import.meta.url)), 'public');
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };

const cart = [
  { name: 'Blue mug', price: 12, count: 2 },
  { name: 'Teapot', price: 30, count: 1 },
  { name: 'Tea towel', price: 6, count: 3 },
];

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (url.pathname === '/api/cart') {
    const total = cart.reduce((sum, p) => sum + p.price * p.count, 0);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ products: cart, total }));
    return;
  }
  const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
  try {
    const body = await readFile(join(root, name));
    res.writeHead(200, { 'content-type': types[extname(name)] ?? 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404);
    res.end('Not found');
  }
});

const port = Number(process.env.PORT) || 3000;
server.listen(port, () => console.log(`stuck-shop is running at http://localhost:${port}`));
