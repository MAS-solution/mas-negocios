// Servidor de prueba: sirve la app y simula las funciones de Supabase con Postgres local (PGlite).
// Uso: node supabase/servidor_prueba.mjs [puerto]   → abrir http://127.0.0.1:4811/?dev&email=dueno@prueba.com
// El mail sale del encabezado x-prueba-email (en Supabase real sale del login con Google).
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, extname, normalize } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
const { PGlite } = await import(pathToFileURL('C:/Users/usuario/Documents/mas-gestion/node_modules/@electric-sql/pglite/dist/index.js').href);

const RAIZ = fileURLToPath(new URL('..', import.meta.url));
const LIC = 'C:/Users/usuario/Documents/consultorio-fono/licencias/';
const PUERTO = +process.argv[2] || 4811;
const db = new PGlite();
await db.exec(`create schema if not exists auth;
  create or replace function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
  do $$ begin create role anon; exception when duplicate_object then null; end $$;
  do $$ begin create role authenticated; exception when duplicate_object then null; end $$;`);
for (const f of ['licencias.sql', 'online.sql', 'terminos.sql']) await db.exec(readFileSync(LIC + f, 'utf8'));
await db.exec(readFileSync(join(RAIZ, 'supabase/negocios.sql'), 'utf8'));
await db.exec(`insert into lic_licencias (codigo, nombre, vence, tipo, email, producto, max_equipos) values
  ('PRUE-BA00-0001', 'Almacén de prueba', current_date + 30, 'online', 'dueno@prueba.com', 'negocios', 2),
  ('PRUE-BA00-0002', 'Negocio vencido', current_date - 3, 'online', 'vencido@prueba.com', 'negocios', 1)`);

const TIPOS = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json', '.json': 'application/json' };
let cola = Promise.resolve(); // una consulta a la vez (el mail va en una variable de sesión)

createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const m = url.pathname.match(/^\/rest\/v1\/rpc\/([a-z_]+)$/);
  if (m && req.method === 'POST') {
    let cuerpo = ''; for await (const c of req) cuerpo += c;
    const args = cuerpo ? JSON.parse(cuerpo) : {};
    const email = String(req.headers['x-prueba-email'] || '');
    const claves = Object.keys(args);
    cola = cola.then(async () => {
      try {
        await db.query(`select set_config('request.jwt.claims', $1, false)`, [JSON.stringify(email ? { email } : {})]);
        const valores = claves.map(k => (args[k] !== null && typeof args[k] === 'object' ? JSON.stringify(args[k]) : args[k]));
        const r = await db.query(`select public.${m[1]}(${claves.map((k, i) => `${k} => $${i + 1}`).join(', ')}) as r`, valores);
        res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(r.rows[0].r));
      } catch (e) {
        res.writeHead(400, { 'content-type': 'application/json' }); res.end(JSON.stringify({ message: e.message, code: e.code || '' }));
      }
    });
    return;
  }
  if (url.pathname === '/__sql' && req.method === 'POST') { // solo para pruebas: consultas directas
    let cuerpo = ''; for await (const c of req) cuerpo += c;
    cola = cola.then(async () => { try { const r = await db.query(cuerpo); res.writeHead(200); res.end(JSON.stringify(r.rows)); } catch (e) { res.writeHead(400); res.end(e.message); } });
    return;
  }
  let ruta = normalize(join(RAIZ, decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname)));
  if (!ruta.startsWith(normalize(RAIZ)) || !existsSync(ruta) || statSync(ruta).isDirectory()) { res.writeHead(404); res.end('no'); return; }
  res.writeHead(200, { 'content-type': TIPOS[extname(ruta)] || 'application/octet-stream', 'cache-control': 'no-store' });
  res.end(readFileSync(ruta));
}).listen(PUERTO, '127.0.0.1', () => console.log(`Servidor de prueba en http://127.0.0.1:${PUERTO}/?dev&email=dueno@prueba.com`));
