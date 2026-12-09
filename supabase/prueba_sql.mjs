// Prueba de negocios.sql en una base Postgres local (PGlite), simulando Supabase (auth.jwt()).
// Uso: node supabase/prueba_sql.mjs   (desde Documents/mas-negocios)
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const PGLITE = 'C:/Users/usuario/Documents/mas-gestion/node_modules/@electric-sql/pglite/dist/index.js';
const { PGlite } = await import(pathToFileURL(PGLITE).href);
const LIC = 'C:/Users/usuario/Documents/consultorio-fono/licencias/';

const db = new PGlite();
let ok = 0, mal = 0;
const t = (nombre, cond, extra) => { if (cond) { ok++; console.log('  ok  ', nombre); } else { mal++; console.log('  MAL ', nombre, extra !== undefined ? JSON.stringify(extra) : ''); } };
const como = async email => db.exec(`select set_config('request.jwt.claims', '${JSON.stringify(email ? { email } : {})}', false)`);
const rpc = async (fn, args = '') => (await db.query(`select public.${fn}(${args}) as r`)).rows[0].r;
const falla = async (fn, args = '') => { try { await rpc(fn, args); return null; } catch (e) { return e.message; } };

await db.exec(`
  create schema if not exists auth;
  create or replace function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
  do $$ begin create role anon; exception when duplicate_object then null; end $$;
  do $$ begin create role authenticated; exception when duplicate_object then null; end $$;
`);
for (const f of ['licencias.sql', 'online.sql', 'terminos.sql']) await db.exec(readFileSync(LIC + f, 'utf8'));
// licencias existentes de Consultorios (como hoy en producción)
await db.exec(`insert into lic_licencias (codigo, nombre, vence, tipo, email) values
  ('AAAA-BBBB-CCCC', 'Leysa', current_date + 20, 'online', 'leysa@gmail.com'),
  ('DDDD-EEEE-FFFF', 'Exe', current_date + 20, 'compu', null)`);

const sql = readFileSync(new URL('./negocios.sql', import.meta.url), 'utf8');
await db.exec(sql); await db.exec(sql);
t('negocios.sql corre dos veces sin error', true);
t('licencias viejas quedan como consultorios', (await db.query(`select count(*)::int n from lic_licencias where producto='consultorios'`)).rows[0].n === 2);

// mismo mail con licencia de los dos productos
await db.exec(`insert into lic_licencias (codigo, nombre, vence, tipo, email, producto, max_equipos) values
  ('NEG1-0000-0001', 'Kiosco Leysa', current_date + 30, 'online', 'leysa@gmail.com', 'negocios', 1),
  ('NEG1-0000-0002', 'Almacén Vencido', current_date - 1, 'online', 'vencido@gmail.com', 'negocios', 1)`);
t('mismo mail puede tener Consultorios y Negocios', true);
let dup = null; try { await db.exec(`insert into lic_licencias (codigo, nombre, vence, tipo, email, producto) values ('X','x',current_date,'online','LEYSA@gmail.com','negocios')`); } catch (e) { dup = e.message; }
t('no se repite mail dentro del mismo producto', /lic_email_online_prod/.test(dup || ''), dup);

await como('leysa@gmail.com');
let r = await rpc('licencia_online');
t('Consultorios sigue viendo SU licencia', r.estado === 'ok' && r.nombre === 'Leysa', r);
r = await rpc('neg_entrar');
t('Negocios: dueño entra ok', r.estado === 'ok' && r.rol === 'dueno' && r.nombre === 'Kiosco Leysa', r);
const nid = r.negocio;
t('neg_entrar crea el negocio una sola vez', (await rpc('neg_entrar')).negocio === nid);
r = await rpc('neg_aceptar_terminos', `'2026-12-09'`);
t('acepta términos de Negocios', r.ok === true);
t('términos de Consultorios no se tocaron', (await db.query(`select terminos_version v from lic_licencias where codigo='AAAA-BBBB-CCCC'`)).rows[0].v === null);
t('neg_entrar devuelve términos', (await rpc('neg_entrar')).terminos === '2026-12-09');

r = await rpc('neg_guardar', `'[{"tabla":"productos","id":"p1","datos":{"nombre":"Salame","precio":12000}},{"tabla":"movimientos","id":"m1","datos":{"productoId":"p1","cant":5}}]'::jsonb`);
t('guardar 2 filas', r.ok && r.n === 2, r);
await rpc('neg_guardar', `'[{"tabla":"productos","id":"p1","datos":{"nombre":"Salame milán","precio":12500}}]'::jsonb`);
r = await rpc('neg_cambios', `null, 1000`);
t('cambios trae 2 filas (la editada, pisada)', r.filas.length === 2 && r.filas.find(f => f.id === 'p1').d.nombre === 'Salame milán', r);
const ult = r.filas[r.filas.length - 1].a;
r = await rpc('neg_cambios', `'${ult}'::timestamptz, 1000`);
t('desde el último trae solo ese (>=)', r.filas.length === 1, r.filas.length);
t('tabla inválida rechazada', /neg_datos_tabla_check|check/.test(await falla('neg_guardar', `'[{"tabla":"usuarios","id":"x","datos":{}}]'::jsonb`) || ''));
t('lote de 501 rechazado', /Lote/.test(await falla('neg_guardar', `(select jsonb_agg(jsonb_build_object('tabla','config','id','c'||g,'datos','{}'::jsonb)) from generate_series(1,501) g)`) || ''));

// cajeros
r = await rpc('neg_usuario_agregar', `'Cajero1@Gmail.com', 'Juan'`);
t('dueño agrega cajero', r.ok === true, r);
r = await rpc('neg_usuario_agregar', `'cajero2@gmail.com', 'Ana'`);
t('cupo: max_equipos=1 no deja un segundo', r.ok === false && /permite 1/.test(r.error), r);
r = await rpc('neg_usuario_agregar', `'vencido@gmail.com', 'X'`);
t('no deja agregar a un dueño de otro negocio', r.ok === false, r);
t('lista cajeros', (await rpc('neg_usuarios_lista')).length === 1);

await como('cajero1@gmail.com');
r = await rpc('neg_entrar');
t('cajero entra al mismo negocio como cajero', r.estado === 'ok' && r.rol === 'cajero' && r.negocio === nid && r.usuario === 'Juan', r);
t('cajero ve los datos', (await rpc('neg_cambios', `null, 10`)).filas.length === 2);
t('cajero puede guardar', (await rpc('neg_guardar', `'[{"tabla":"ventas","id":"v1","datos":{"total":3000}}]'::jsonb`)).ok);
t('cajero NO puede ver usuarios', /Solo el due/.test(await falla('neg_usuarios_lista') || ''));
t('cajero NO puede agregar usuarios', /Solo el due/.test(await falla('neg_usuario_agregar', `'x@y.com','x'`) || ''));

await como('vencido@gmail.com');
r = await rpc('neg_entrar');
t('licencia vencida → vencida', r.estado === 'vencida', r);
t('vencida no puede leer datos', /Licencia/.test(await falla('neg_cambios', `null, 10`) || ''));

await como('otro@gmail.com');
t('mail sin licencia → sin-licencia', (await rpc('neg_entrar')).estado === 'sin-licencia');
t('sin licencia no lee', /Licencia/.test(await falla('neg_cambios', `null, 10`) || ''));
await como(null);
t('sin sesión → sin-sesion', (await rpc('neg_entrar')).estado === 'sin-sesion');

// suspensión corta también al cajero
await db.exec(`update lic_licencias set activo=false where codigo='NEG1-0000-0001'`);
await como('cajero1@gmail.com');
t('licencia suspendida: cajero queda afuera', (await rpc('neg_entrar')).estado === 'suspendida');
t('suspendida: cajero no guarda', /Licencia/.test(await falla('neg_guardar', `'[]'::jsonb`) || ''));
await db.exec(`update lic_licencias set activo=true where codigo='NEG1-0000-0001'`);
await como('leysa@gmail.com');
t('dueño quita cajero', (await rpc('neg_usuario_quitar', `'CAJERO1@gmail.com'`)).ok === true);
await como('cajero1@gmail.com');
t('cajero quitado ya no entra', (await rpc('neg_entrar')).estado === 'sin-licencia');

// permisos de roles
const g = await db.query(`select has_function_privilege('anon','public.neg_cambios(timestamptz,int)','execute') a,
  has_function_privilege('authenticated','public.neg_cambios(timestamptz,int)','execute') b,
  has_function_privilege('authenticated','public.neg_mi_negocio(boolean)','execute') c,
  has_table_privilege('authenticated','public.neg_datos','select') d`);
const p = g.rows[0];
t('anon no ejecuta, authenticated sí, interna oculta, tabla cerrada', !p.a && p.b && !p.c && !p.d, p);

console.log(`\n${ok} ok, ${mal} mal`);
process.exit(mal ? 1 : 0);
