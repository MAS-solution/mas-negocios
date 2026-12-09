'use strict';
/* MAS Negocios — punto de venta online con licencia (como MAS Consultorios).
   - Entrar: Google → Supabase (proyecto global). Licencia por mail, producto 'negocios' (neg_entrar).
   - Datos: Supabase (neg_datos) + copia en este equipo (IndexedDB). Si se corta internet sigue vendiendo
     y sube lo pendiente cuando vuelve. El stock sale de sumar los movimientos (no se pisa entre compus).
   - Modo prueba (solo en localhost): ?prueba  → sin login ni nube.
                                      ?dev&email=x → contra el servidor de prueba local (supabase/servidor_prueba.mjs). */

const SB_URL = 'https://mpfrcnrdlyjmrlxpttrb.supabase.co';
const SB_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im1wZnJjbnJkbHlqbXJseHB0dHJiIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTQ5NjIxNzUsImV4cCI6MjExMDUzODE3NX0.SNBQTpLdnd_M5NxgrNO1xnwiaVbesR05tMqdLTvGX4Q';
const GOOGLE_CLIENT_ID = '7581436825-3n7o2li1hdpf0uu1kaj341o4pl5rf6t4.apps.googleusercontent.com';
const TERMINOS_V = '2026-12-09';
const VERSION = '2026.12.09b';
const CONTACTO = `<p class="contacto">Escribinos a <a href="mailto:soporte@mas-web.com.ar">soporte@mas-web.com.ar</a><br>o por WhatsApp al <a href="https://wa.me/5493513107481" target="_blank" rel="noopener">351 310-7481</a></p>`;
const DIAS_SIN_INTERNET = 3;

const params = new URLSearchParams(location.search);
const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
const PRUEBA = LOCAL && params.has('prueba');
const DEV = LOCAL && params.has('dev');

// ---------- utilidades ----------
const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const r2 = n => Math.round((Number(n) || 0) * 100) / 100;
const r3 = n => Math.round((Number(n) || 0) * 1000) / 1000;
const plata = n => '$ ' + (Number(n) || 0).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const cant = n => (Number(n) || 0).toLocaleString('es-AR', { maximumFractionDigits: 3 });
const z2 = n => String(n).padStart(2, '0');
const diaLocal = d => `${d.getFullYear()}-${z2(d.getMonth() + 1)}-${z2(d.getDate())}`;
const hoy = () => diaLocal(new Date());
const hora = iso => new Date(iso).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' });
const fechaHora = iso => new Date(iso).toLocaleString('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const fechaCorta = dia => { const [a, m, d] = String(dia).slice(0, 10).split('-'); return `${d}/${m}/${a}`; };
const normal = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2, 12));
const unidadTxt = p => (p && p.unidad === 'kg' ? 'kg' : 'u.');
// JSON con claves ordenadas: para comparar lo local con lo que vuelve de la nube (jsonb reordena)
const canon = o => JSON.stringify(o, (k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.keys(v).sort().reduce((a, x) => { a[x] = v[x]; return a; }, {}) : v));
function numero(v) {
  if (typeof v === 'number') return v;
  let s = String(v ?? '').trim().replace(/\$/g, '').replace(/\s/g, '');
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  const n = parseFloat(s);
  return isNaN(n) ? 0 : n;
}
const lsGet = (k, def) => { try { const v = localStorage.getItem(k); return v === null ? def : JSON.parse(v); } catch { return def; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* lleno */ } };

const ACC = {}, FORMS = {}, CAMBIOS = {}, VISTAS = {}, DESPUES = {};

// ---------- sesión ----------
let sb = null, EMAIL = '', LIC = null, SIN_CONEXION_AL_ENTRAR = false;
const esDueno = () => !LIC || LIC.rol !== 'cajero';
// configuración de ESTE equipo (no viaja a la nube)
const DISP = Object.assign({ puesto: 1, ancho: 80, ticket: 'preguntar' }, lsGet('mas-negocios-equipo', {}));
const guardarDisp = () => lsSet('mas-negocios-equipo', DISP);

// =====================================================================
// BASE LOCAL (IndexedDB) — una por negocio
// =====================================================================
const TABLAS = ['productos', 'ventas', 'movimientos', 'cajas', 'config'];
const DB = {
  db: null,
  abrir(nombre) {
    return new Promise((ok, mal) => {
      const req = indexedDB.open(nombre, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        for (const s of TABLAS) if (!db.objectStoreNames.contains(s)) db.createObjectStore(s, { keyPath: 'id' });
        if (!db.objectStoreNames.contains('pendientes')) db.createObjectStore('pendientes', { keyPath: 'k' });
        if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'k' });
      };
      req.onsuccess = () => { this.db = req.result; ok(); };
      req.onerror = () => mal(req.error);
    });
  },
  todos(store) {
    return new Promise((ok, mal) => {
      const r = this.db.transaction(store).objectStore(store).getAll();
      r.onsuccess = () => ok(r.result); r.onerror = () => mal(r.error);
    });
  },
  tx(stores, fn) {
    return new Promise((ok, mal) => {
      const tx = this.db.transaction(stores, 'readwrite');
      fn(tx);
      tx.oncomplete = () => ok(); tx.onerror = () => mal(tx.error);
      tx.onabort = () => mal(tx.error || new Error('Operación cancelada'));
    });
  },
};

// ---------- estado en memoria ----------
const S = { productos: [], ventas: [], movimientos: [], cajas: [], config: null };
const POS = {};          // tabla → Map(id → posición en el array)
const STOCK = new Map(); // productoId → stock (suma de movimientos)
const PEND = new Set();  // 'tabla:id' con cambios sin subir
const CONFIG_BASE = { id: 'general', negocio: 'Mi negocio', diasHistoria: 30, diasCobertura: 7, ticketEncabezado: '', ticketPie: '¡Gracias por su compra!' };

function indexar(t) { POS[t] = new Map(S[t].map((o, i) => [o.id, i])); }
function poner(t, obj) {
  if (t === 'config') { S.config = Object.assign({}, CONFIG_BASE, obj); return; }
  const i = POS[t].get(obj.id);
  if (i === undefined) { POS[t].set(obj.id, S[t].length); S[t].push(obj); } else S[t][i] = obj;
}
function recalcularStock() {
  STOCK.clear();
  for (const m of S.movimientos) STOCK.set(m.productoId, r3((STOCK.get(m.productoId) || 0) + m.cant));
}
const stk = p => r3(STOCK.get(p.id) || 0);

async function cargarTodo() {
  for (const t of ['productos', 'ventas', 'movimientos', 'cajas']) { S[t] = await DB.todos(t); indexar(t); }
  const conf = await DB.todos('config');
  S.config = Object.assign({}, CONFIG_BASE, conf.find(c => c.id === 'general') || {});
  PEND.clear(); for (const p of await DB.todos('pendientes')) PEND.add(p.k);
  const meta = await DB.todos('meta');
  Sync.cursor = (meta.find(m => m.k === 'cursor') || {}).v || null;
  recalcularStock();
}

// Guarda cambios locales (y los deja en cola para subir). cambios = [[tabla, objeto], ...]
async function guardar(cambios) {
  const v = Date.now() + Math.random();
  await DB.tx([...new Set(cambios.map(c => c[0])), 'pendientes'], tx => {
    for (const [t, obj] of cambios) {
      tx.objectStore(t).put(obj);
      if (!PRUEBA) tx.objectStore('pendientes').put({ k: t + ':' + obj.id, tabla: t, id: obj.id, datos: obj, v });
    }
  });
  let rehacer = false;
  for (const [t, obj] of cambios) {
    if (t === 'movimientos') { if (POS.movimientos.has(obj.id)) rehacer = true; else STOCK.set(obj.productoId, r3((STOCK.get(obj.productoId) || 0) + obj.cant)); }
    poner(t, obj);
    if (!PRUEBA) PEND.add(t + ':' + obj.id);
  }
  if (rehacer) recalcularStock();
  Sync.programar();
}
const mov = (productoId, tipo, cantidad, nota, extra) => Object.assign({ id: uid(), fecha: new Date().toISOString(), productoId, tipo, cant: r3(cantidad), nota, usuario: EMAIL }, extra || {});

// =====================================================================
// SINCRONIZACIÓN con Supabase
// =====================================================================
const Sync = {
  cursor: null, estado: 'ok', ocupado: false, otraVez: false, timer: null, error: '',
  programar() { if (PRUEBA) return; clearTimeout(this.timer); this.timer = setTimeout(() => this.ciclo(), 800); pintarEstado(); },
  async ciclo() {
    if (PRUEBA || !sb || !appAbierta) return;
    if (this.ocupado) { this.otraVez = true; return; }
    this.ocupado = true;
    try {
      await this.empujar();
      const cambio = await this.traer();
      this.estado = 'ok'; this.error = '';
      if (cambio) renderSeguro();
    } catch (e) {
      this.error = e.message || String(e);
      this.estado = /licencia|permission|jwt/i.test(this.error) ? 'licencia' : 'sin-conexion';
      if (this.estado === 'licencia') { aviso('La licencia ya no está activa', true); setTimeout(() => location.reload(), 2500); }
    } finally {
      this.ocupado = false; pintarEstado();
      if (this.otraVez) { this.otraVez = false; this.programar(); }
    }
  },
  async empujar() {
    for (let vueltas = 0; vueltas < 100; vueltas++) {
      const lote = (await DB.todos('pendientes')).slice(0, 300);
      if (!lote.length) return;
      const { error } = await sb.rpc('neg_guardar', { p_filas: lote.map(p => ({ tabla: p.tabla, id: p.id, datos: p.datos })) });
      if (error) throw error;
      // borra de la cola solo si no se volvió a cambiar mientras subía
      await DB.tx(['pendientes'], tx => {
        const st = tx.objectStore('pendientes');
        for (const p of lote) { const r = st.get(p.k); r.onsuccess = () => { if (r.result && r.result.v === p.v) { st.delete(p.k); PEND.delete(p.k); } }; }
      });
    }
  },
  async traer() {
    let desde = this.cursor ? new Date(Date.parse(this.cursor) - 60000).toISOString() : null; // 1 min de solapamiento
    let cambio = false;
    for (let vueltas = 0; vueltas < 1000; vueltas++) {
      const { data, error } = await sb.rpc('neg_cambios', { p_desde: desde, p_limite: 1000 });
      if (error) throw error;
      const filas = data.filas || [];
      if (await aplicarRemotos(filas.filter(f => !PEND.has(f.t + ':' + f.id)))) cambio = true;
      if (filas.length) { const u = filas[filas.length - 1].a; if (!this.cursor || Date.parse(u) > Date.parse(this.cursor)) this.cursor = u; }
      if (filas.length < 1000 || filas[filas.length - 1].a === desde) break;
      desde = filas[filas.length - 1].a;
    }
    await DB.tx(['meta'], tx => tx.objectStore('meta').put({ k: 'cursor', v: this.cursor }));
    return cambio;
  },
};
async function aplicarRemotos(filas) {
  const cambiados = [];
  for (const f of filas) {
    const obj = Object.assign({}, f.d, { id: f.id });
    const actual = f.t === 'config' ? S.config : (POS[f.t].has(f.id) ? S[f.t][POS[f.t].get(f.id)] : null);
    if (actual && canon(actual) === canon(f.t === 'config' ? Object.assign({}, CONFIG_BASE, obj) : obj)) continue;
    cambiados.push([f.t, obj]);
  }
  if (!cambiados.length) return false;
  await DB.tx([...new Set(cambiados.map(c => c[0]))], tx => { for (const [t, o] of cambiados) tx.objectStore(t).put(o); });
  for (const [t, o] of cambiados) poner(t, o);
  if (cambiados.some(c => c[0] === 'movimientos')) recalcularStock();
  return true;
}
let renderPendiente = false;
function renderSeguro() {
  const a = document.activeElement;
  const escribiendo = a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && a.value && a.id !== 'scan';
  if (!$('#modal').hidden || escribiendo || ($('#scan') && $('#scan').value)) { renderPendiente = true; return; }
  renderPendiente = false; render();
}
function pintarEstado() {
  const e = $('#chip-sync'); if (!e) return;
  if (PRUEBA) { e.className = 'chip-sync prueba'; e.textContent = 'MODO PRUEBA'; return; }
  const n = PEND.size;
  if (Sync.estado === 'sin-conexion' || !navigator.onLine) { e.className = 'chip-sync mal'; e.textContent = n ? `SIN INTERNET · ${n} sin subir` : 'SIN INTERNET'; e.title = Sync.error; }
  else if (n) { e.className = 'chip-sync pend'; e.textContent = `GUARDANDO ${n}…`; e.title = ''; }
  else { e.className = 'chip-sync ok'; e.textContent = 'GUARDADO'; e.title = 'Todo guardado en la nube'; }
}

// ---------- búsquedas ----------
const prodPorId = id => S.productos[POS.productos.get(id)];
const prodPorCodigo = c => {
  c = String(c || '').trim(); if (!c) return null;
  const a = activos();
  return a.find(p => p.codigo === c) || a.find(p => p.interno && String(p.interno).toLowerCase() === c.toLowerCase()) || null;
};
// código interno: el próximo número libre (1, 2, 3…), para los que no tienen código de barras o para tipearlo corto
const siguienteInterno = () => 1 + S.productos.reduce((m, p) => (/^\d+$/.test(p.interno || '') ? Math.max(m, +p.interno) : m), 0);
const codTxt = p => [p.interno ? '#' + p.interno : '', p.codigo || ''].filter(Boolean).join(' · ');
const activos = () => S.productos.filter(p => p.activo !== false);
const cajaAbierta = () => S.cajas.find(c => !c.cerrada && c.puesto === DISP.puesto) || null;
const lista = campo => [...new Set(activos().map(p => (p[campo] || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));
function buscarProductos(texto, max = 8) {
  const t = normal(texto).split(/\s+/).filter(Boolean);
  if (!t.length) return [];
  const q = t.join(' ');
  // orden: código exacto → nombre que empieza igual → alguna palabra que empieza igual → el resto (y alfabético)
  const puntaje = p => {
    const n = normal(p.nombre);
    if (normal(String(p.interno || '')) === q || normal(p.codigo || '') === q) return 0;
    if (n.startsWith(q)) return 1;
    if (t.every(x => n.split(/\s+/).some(w => w.startsWith(x)))) return 2;
    return 3;
  };
  return activos().filter(p => { const h = normal(p.nombre + ' ' + p.codigo + ' ' + (p.interno || '') + ' ' + (p.proveedor || '') + ' ' + (p.rubro || '')); return t.every(x => h.includes(x)); })
    .map(p => [puntaje(p), p]).sort((x, y) => x[0] - y[0] || x[1].nombre.localeCompare(y[1].nombre)).slice(0, max).map(x => x[1]);
}
const sub = l => (l.importe != null ? r2(l.importe) : r2(l.cant * l.precio));
const nroTicket = v => String(v.puesto || 1).padStart(4, '0') + '-' + String(v.numero).padStart(8, '0');
const siguienteNumero = () => 1 + S.ventas.reduce((m, v) => (v.puesto === DISP.puesto && v.numero > m ? v.numero : m), 0);

// =====================================================================
// AVISOS Y MODAL
// =====================================================================
let avisoT;
function aviso(txt, error = false) {
  const a = $('#aviso');
  a.textContent = txt; a.className = 'aviso' + (error ? ' error' : ''); a.hidden = false;
  clearTimeout(avisoT); avisoT = setTimeout(() => { a.hidden = true; }, error ? 4000 : 2400);
}
let alCerrarModal = null;
function abrirModal(html, alMontar, alCerrar) {
  $('#modal-caja').innerHTML = html;
  $('#modal').hidden = false;
  alCerrarModal = alCerrar || null;
  if (alMontar) alMontar($('#modal-caja'));
  const f = $('#modal-caja [autofocus]'); if (f) { f.focus(); if (f.select) f.select(); }
}
function cerrarModal() {
  $('#modal').hidden = true; $('#modal-caja').innerHTML = '';
  const cb = alCerrarModal; alCerrarModal = null;
  if (cb) cb(); else if (renderPendiente) renderSeguro(); else enfocarEscaner();
}
function confirmar(titulo, texto, botonTxt = 'Confirmar') {
  return new Promise(ok => {
    let resp = false;
    abrirModal(`<h2>${esc(titulo)}</h2><p>${texto}</p>
      <div class="acciones"><button class="btn fantasma" data-acc="cerrarModal">Cancelar</button><button class="btn primario" id="si" autofocus>${esc(botonTxt)}</button></div>`,
      m => { $('#si', m).onclick = () => { resp = true; cerrarModal(); }; },
      () => { ok(resp); enfocarEscaner(); });
  });
}

// =====================================================================
// RUTEO
// =====================================================================
const SOLO_DUENO = ['productos', 'sugerido'];
let ruta = 'vender';
function render() {
  ruta = (location.hash || '#vender').slice(1).split('?')[0];
  if (!VISTAS[ruta] || (!esDueno() && SOLO_DUENO.includes(ruta))) ruta = 'vender';
  document.querySelectorAll('#menu a').forEach(a => { a.classList.toggle('activo', a.dataset.ruta === ruta); a.hidden = !esDueno() && SOLO_DUENO.includes(a.dataset.ruta); });
  const c = cajaAbierta();
  const chip = $('#chip-caja');
  chip.className = 'chip-caja ' + (c ? 'abierta' : 'cerrada');
  chip.textContent = (c ? 'CAJA ABIERTA · ' + hora(c.abierta) : 'CAJA CERRADA') + (DISP.puesto !== 1 ? ' · PUESTO ' + DISP.puesto : '');
  $('#vista').innerHTML = VISTAS[ruta]();
  if (DESPUES[ruta]) DESPUES[ruta]();
  pintarEstado();
}
function enfocarEscaner() { if (!$('#modal').hidden) return; const s = $('#scan'); if (s) s.focus(); }

// Desplegable mientras se escribe en el buscador (#scan): flechas para moverse, Enter o clic para elegir.
// Con el lector (solo números largos) no se abre, así no molesta.
function activarDesplegable(elegir) {
  const inp = $('#scan'); if (!inp || !inp.form) return;
  const box = document.createElement('div'); box.className = 'desplegable'; box.hidden = true; inp.form.appendChild(box);
  let items = [], sel = -1;
  const ocultar = () => { box.hidden = true; items = []; sel = -1; };
  const pintar = () => {
    box.innerHTML = items.map((p, i) => `<div class="opcion${i === sel ? ' sel' : ''}" data-i="${i}">
      <span><b>${esc(p.nombre)}</b> <span class="suave mono chico">${esc(codTxt(p))}</span>${p.porPrecio ? ' <span class="chip info">por importe</span>' : ''}</span>
      <span class="mono">${plata(p.precio)}${p.unidad === 'kg' ? '/kg' : ''} <span class="suave">· stock ${cant(stk(p))}</span></span></div>`).join('');
    box.hidden = !items.length;
    const o = box.querySelector('.sel'); if (o) o.scrollIntoView({ block: 'nearest' });
  };
  const elegirItem = i => { const p = items[i]; if (!p) return; const { n, explicito } = leerCantidadYTexto(inp.value); inp.value = ''; ocultar(); elegir(p, n, explicito); };
  inp.addEventListener('input', () => {
    const { t } = leerCantidadYTexto(inp.value);
    if (!t || /^\d{6,}$/.test(t)) return ocultar();
    items = buscarProductos(t, 10);
    sel = /[a-zñáéíóú]/i.test(t) ? 0 : -1;
    pintar();
  });
  inp.addEventListener('keydown', e => {
    if (box.hidden) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(items.length - 1, sel + 1); pintar(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(0, sel - 1); pintar(); }
    else if (e.key === 'Escape') { e.preventDefault(); ocultar(); }
    else if (e.key === 'Enter' && sel >= 0) { e.preventDefault(); elegirItem(sel); }
  });
  box.addEventListener('mousedown', e => { const o = e.target.closest('.opcion'); if (o) { e.preventDefault(); elegirItem(+o.dataset.i); } });
  inp.addEventListener('blur', () => setTimeout(ocultar, 150));
}

// =====================================================================
// VENDER
// =====================================================================
let carrito = []; // {productoId, codigo, nombre, cant, precio, costo, importe?, unidad?}
let resultadosVenta = [];
let ultimaVenta = null;
const totalCarrito = () => r2(carrito.reduce((a, l) => a + sub(l), 0));

VISTAS.vender = () => {
  const total = totalCarrito();
  const filas = carrito.map((l, i) => {
    const p = l.productoId ? prodPorId(l.productoId) : null;
    const usado = p ? carrito.filter(x => x.productoId === p.id).reduce((a, x) => a + x.cant, 0) : 0;
    const stockChip = p ? (stk(p) - usado < 0 ? `<span class="chip peligro">stock ${cant(stk(p))}</span>` : '') : '<span class="chip neutro">sin código</span>';
    const porImporte = l.importe != null;
    return `<tr>
      <td><b>${esc(l.nombre)}</b><div class="suave mono chico">${esc(l.codigo || '')}</div></td>
      <td>${stockChip}</td>
      <td class="num">${porImporte ? `<span class="mono">${cant(l.cant)} ${l.unidad === 'kg' ? 'kg' : 'u.'}</span>` : `<input class="cant-in" type="number" step="any" min="0" value="${l.cant}" data-cambio="cantLinea" data-i="${i}">`}</td>
      <td class="num">${plata(l.precio)}${porImporte && l.unidad === 'kg' ? '<span class="suave"> /kg</span>' : ''}</td>
      <td class="num">${porImporte ? `<input class="cant-in ancho-imp" type="number" step="0.01" min="0" value="${l.importe}" data-cambio="importeLinea" data-i="${i}" title="Importe">` : `<b>${plata(sub(l))}</b>`}</td>
      <td><button class="btn chico fantasma" data-acc="quitarLinea" data-i="${i}" title="Quitar">✕</button></td>
    </tr>`;
  }).reverse().join('');
  const res = resultadosVenta.length ? `<div class="resultados">${resultadosVenta.map(p => `
      <button class="btn resultado" data-acc="agregarId" data-id="${esc(p.id)}"><span><b>${esc(p.nombre)}</b> <span class="suave mono">${esc(codTxt(p))}</span>${p.porPrecio ? ' <span class="chip info">por importe</span>' : ''}</span><span class="mono">${plata(p.precio)}${p.unidad === 'kg' ? '/kg' : ''} · stock ${cant(stk(p))}</span></button>`).join('')}</div>` : '';
  const c = cajaAbierta();
  return `<section class="vender">
    <div>
      <form class="escaner" data-form="escanear">
        <input id="scan" autocomplete="off" placeholder="Pasá el lector o escribí código / nombre   (código de barras o interno · 3*código = 3 unidades · 3000*salame = $3000)">
        <button class="btn primario">Agregar</button>
      </form>
      ${res}
      <div class="tabla-caja">
        <table>
          <thead><tr><th>Producto</th><th></th><th class="num">Cant.</th><th class="num">Precio</th><th class="num">Subtotal</th><th></th></tr></thead>
          <tbody>${filas || '<tr><td colspan="6" class="vacio">Pasá el primer producto por el lector</td></tr>'}</tbody>
        </table>
      </div>
    </div>
    <aside class="card panel-total">
      <div class="label">Total a cobrar</div>
      <div class="total-grande">${plata(total)}</div>
      <div class="suave">${carrito.length} ${carrito.length === 1 ? 'línea' : 'líneas'}</div>
      <button class="btn acento grande" data-acc="cobrar" ${carrito.length ? '' : 'disabled'}>Cobrar  (F2)</button>
      <button class="btn" data-acc="suelto">Artículo sin código / a mano</button>
      <button class="btn fantasma" data-acc="vaciar" ${carrito.length ? '' : 'disabled'}>Vaciar</button>
      ${c ? '' : '<div class="nota">La caja está cerrada. Al cobrar te pide abrirla.</div>'}
      ${ultimaVenta ? `<div class="ultima">Última venta <b class="mono">${nroTicket(ultimaVenta)}</b> · ${plata(ultimaVenta.total)}${ultimaVenta.vuelto > 0 ? ` · vuelto <b class="mono">${plata(ultimaVenta.vuelto)}</b>` : ''}
        <button class="btn chico" data-acc="ticketUltima" style="margin-top:8px;width:100%">Imprimir ticket</button></div>` : ''}
    </aside>
  </section>`;
};
DESPUES.vender = () => { enfocarEscaner(); activarDesplegable((p, n, ex) => agregarAlCarrito(p, n, ex)); };

function agregarAlCarrito(p, n = 1, explicito = false) {
  if (p.porPrecio) return explicito ? agregarPorImporte(p, n) : pedirImporte(p);
  const l = carrito.find(x => x.productoId === p.id && x.importe == null);
  if (l) { l.cant = r3(l.cant + n); carrito.push(carrito.splice(carrito.indexOf(l), 1)[0]); }
  else carrito.push({ productoId: p.id, codigo: p.codigo, nombre: p.nombre, cant: n, precio: p.precio, costo: p.costo || 0, unidad: p.unidad || 'u' });
  resultadosVenta = [];
  render();
}
function agregarPorImporte(p, importe) {
  importe = r2(importe);
  if (importe <= 0) return aviso('Poné cuánto cobrás', true);
  carrito.push({ productoId: p.id, codigo: p.codigo, nombre: p.nombre, cant: p.precio > 0 ? r3(importe / p.precio) : 1, precio: p.precio, costo: p.costo || 0, importe, unidad: p.unidad || 'u' });
  resultadosVenta = [];
  render();
}
function pedirImporte(p) {
  abrirModal(`<h2>${esc(p.nombre)}</h2>
    <p class="suave">${p.precio > 0 ? `${plata(p.precio)} ${p.unidad === 'kg' ? 'el kilo' : 'la unidad'}. ` : ''}¿Cuánto le cobrás?</p>
    <form id="form-imp" class="grilla">
      <label class="campo"><span>Importe a cobrar</span><input name="importe" type="number" step="0.01" min="0" required autofocus class="input-grande"></label>
      <div id="equiv" class="suave mono"></div>
      <div class="acciones"><button type="button" class="btn fantasma" data-acc="cerrarModal">Cancelar</button><button class="btn primario">Agregar</button></div>
    </form>`, m => {
    const f = $('#form-imp', m);
    f.oninput = () => { const i = numero(f.importe.value); $('#equiv', m).textContent = p.precio > 0 && i > 0 ? `= ${cant(r3(i / p.precio))} ${unidadTxt(p)}` : ''; };
    f.onsubmit = e => { e.preventDefault(); const i = numero(f.importe.value); if (i <= 0) return aviso('Poné cuánto cobrás', true); cerrarModal(); agregarPorImporte(p, i); };
  });
}
function leerCantidadYTexto(txt) {
  const m = txt.match(/^(\d+(?:[.,]\d+)?)\s*[*x]\s*(.+)$/i);
  return m ? { n: numero(m[1]), t: m[2].trim(), explicito: true } : { n: 1, t: txt.trim(), explicito: false };
}

FORMS.escanear = () => {
  const inp = $('#scan');
  const { n, t, explicito } = leerCantidadYTexto(inp.value);
  inp.value = '';
  if (!t) return;
  const p = prodPorCodigo(t);
  if (p) return agregarAlCarrito(p, n, explicito);
  const encontrados = buscarProductos(t);
  if (encontrados.length === 1 && !/^\d{6,}$/.test(t)) return agregarAlCarrito(encontrados[0], n, explicito);
  if (encontrados.length) { resultadosVenta = encontrados; render(); return; }
  if (/^\d{4,}$/.test(t)) {
    if (!esDueno()) return aviso(`El código ${t} no está cargado. Avisale al dueño.`, true);
    abrirModal(`<h2>Código no cargado</h2><p>El código <b class="mono">${esc(t)}</b> no está en tus productos.</p>
      <div class="acciones"><button class="btn fantasma" data-acc="cerrarModal">Cancelar</button><button class="btn primario" id="alta" autofocus>Darlo de alta ahora</button></div>`,
      m => { $('#alta', m).onclick = () => formProducto({ codigo: t }, p2 => { if (p2) agregarAlCarrito(p2, n, explicito); else render(); }); });
  } else aviso('No encontré "' + t + '"', true);
};

ACC.agregarId = el => { const p = prodPorId(el.dataset.id); if (p) agregarAlCarrito(p); };
ACC.quitarLinea = el => { carrito.splice(+el.dataset.i, 1); render(); };
ACC.vaciar = async () => { if (await confirmar('Vaciar la venta', 'Se sacan todos los productos de esta venta.', 'Vaciar')) { carrito = []; render(); } };
CAMBIOS.cantLinea = el => {
  const l = carrito[+el.dataset.i]; if (!l) return;
  const v = r3(numero(el.value));
  if (v <= 0) carrito.splice(+el.dataset.i, 1); else l.cant = v;
  render();
};
CAMBIOS.importeLinea = el => {
  const l = carrito[+el.dataset.i]; if (!l) return;
  const v = r2(numero(el.value));
  if (v <= 0) carrito.splice(+el.dataset.i, 1); else { l.importe = v; l.cant = l.precio > 0 ? r3(v / l.precio) : 1; }
  render();
};

ACC.suelto = () => {
  abrirModal(`<h2>Artículo sin código</h2><p class="suave">Para cobrar algo que no está cargado: poné qué es y cuánto cobrás.</p>
    <form data-form="suelto" class="campos">
      <label class="campo ancho"><span>Descripción</span><input name="nombre" value="Varios" required></label>
      <label class="campo"><span>Precio</span><input name="precio" type="number" step="0.01" min="0" required autofocus></label>
      <label class="campo"><span>Cantidad</span><input name="cant" type="number" step="any" min="0" value="1" required></label>
      <div class="acciones ancho"><button type="button" class="btn fantasma" data-acc="cerrarModal">Cancelar</button><button class="btn primario">Agregar</button></div>
    </form>`);
};
FORMS.suelto = f => {
  const d = Object.fromEntries(new FormData(f));
  const precio = r2(numero(d.precio)), n = r3(numero(d.cant));
  if (precio <= 0 || n <= 0) return aviso('Poné precio y cantidad', true);
  carrito.push({ productoId: null, codigo: '', nombre: d.nombre.trim() || 'Varios', cant: n, precio, costo: 0 });
  cerrarModal(); render();
};

// ----- cobro -----
ACC.cobrar = () => {
  if (!carrito.length) return;
  if (!cajaAbierta()) return pedirAperturaCaja(() => ACC.cobrar());
  const total = totalCarrito();
  let medio = 'efectivo';
  abrirModal(`<h2>Cobrar</h2>
    <div class="label">Total</div><div class="total-grande">${plata(total)}</div>
    <div class="medios">
      <button type="button" class="medio activo" data-medio="efectivo">Efectivo</button>
      <button type="button" class="medio" data-medio="transferencia">Transferencia</button>
      <button type="button" class="medio" data-medio="mixto">Mixto</button>
    </div>
    <form id="form-cobro" class="grilla">
      <label class="campo" id="c-recibido"><span>Paga con (efectivo)</span><input name="recibido" type="number" step="0.01" min="0" placeholder="${total}" autofocus></label>
      <label class="campo" id="c-efectivo" hidden><span>Parte en efectivo</span><input name="efectivo" type="number" step="0.01" min="0"></label>
      <div id="c-detalle"></div>
      <div class="acciones"><button type="button" class="btn fantasma" data-acc="cerrarModal">Cancelar</button><button class="btn acento" id="confirmar-cobro">Confirmar venta  (Enter)</button></div>
    </form>`, m => {
    const f = $('#form-cobro', m);
    const calc = () => {
      const rec = f.recibido.value === '' ? total : numero(f.recibido.value);
      const ef = numero(f.efectivo.value);
      let html = '';
      if (medio === 'efectivo') {
        const vuelto = r2(rec - total);
        html = vuelto >= 0 ? `<div class="label">Vuelto</div><div class="vuelto">${plata(vuelto)}</div>` : `<div class="chip peligro">Faltan ${plata(-vuelto)}</div>`;
      } else if (medio === 'mixto') {
        html = `<div class="kpis" style="margin:0"><div class="kpi"><div class="label">Efectivo</div><div class="valor">${plata(ef)}</div></div><div class="kpi"><div class="label">Transferencia</div><div class="valor">${plata(Math.max(0, total - ef))}</div></div></div>`;
      } else html = `<div class="suave">Revisá que la transferencia de <b class="mono">${plata(total)}</b> haya entrado.</div>`;
      $('#c-detalle', m).innerHTML = html;
    };
    m.querySelectorAll('[data-medio]').forEach(b => b.onclick = () => {
      medio = b.dataset.medio;
      m.querySelectorAll('[data-medio]').forEach(x => x.classList.toggle('activo', x === b));
      $('#c-recibido', m).hidden = medio !== 'efectivo';
      $('#c-efectivo', m).hidden = medio !== 'mixto';
      (medio === 'efectivo' ? f.recibido : medio === 'mixto' ? f.efectivo : $('#confirmar-cobro', m)).focus();
      calc();
    });
    f.oninput = calc; calc();
    f.onsubmit = async e => {
      e.preventDefault();
      let pago;
      if (medio === 'efectivo') {
        const rec = f.recibido.value === '' ? total : r2(numero(f.recibido.value));
        if (rec < total) return aviso('Lo que paga no alcanza', true);
        pago = { efectivo: total, transferencia: 0, recibido: rec, vuelto: r2(rec - total), medio };
      } else if (medio === 'transferencia') pago = { efectivo: 0, transferencia: total, recibido: 0, vuelto: 0, medio };
      else {
        const ef = r2(numero(f.efectivo.value));
        if (ef <= 0 || ef >= total) return aviso('En mixto la parte en efectivo tiene que ser mayor a 0 y menor al total', true);
        pago = { efectivo: ef, transferencia: r2(total - ef), recibido: ef, vuelto: 0, medio };
      }
      $('#confirmar-cobro', m).disabled = true;
      try {
        const v = await registrarVenta(pago);
        cerrarModal();
        aviso('Venta registrada' + (pago.vuelto > 0 ? ' · vuelto ' + plata(pago.vuelto) : ''));
        if (DISP.ticket === 'siempre') imprimirTicket(v);
        else if (DISP.ticket === 'preguntar') preguntarTicket(v);
      } catch (err) { console.error(err); aviso('No se pudo guardar la venta: ' + err.message, true); $('#confirmar-cobro', m).disabled = false; }
    };
  });
};
function preguntarTicket(v) {
  abrirModal(`<h2>¿Imprimir ticket?</h2><p class="suave">Venta ${nroTicket(v)} · ${plata(v.total)}${v.vuelto > 0 ? ` · vuelto <b class="mono">${plata(v.vuelto)}</b>` : ''}</p>
    <div class="acciones"><button class="btn fantasma" data-acc="cerrarModal">No (Esc)</button><button class="btn primario" id="imp-si" autofocus>Imprimir (Enter)</button></div>`,
    m => { $('#imp-si', m).onclick = () => { cerrarModal(); imprimirTicket(v); }; });
}
ACC.ticketUltima = () => { if (ultimaVenta) imprimirTicket(ultimaVenta); };

async function registrarVenta(pago) {
  const caja = cajaAbierta();
  const items = carrito.map(l => ({ ...l }));
  const venta = { id: uid(), puesto: DISP.puesto, numero: siguienteNumero(), fecha: new Date().toISOString(), dia: hoy(), items, total: totalCarrito(), ...pago, cajaId: caja.id, anulada: false, usuario: EMAIL };
  const cambios = [['ventas', venta]];
  for (const it of items) if (it.productoId) cambios.push(['movimientos', mov(it.productoId, 'venta', -it.cant, 'Venta ' + nroTicket(venta), { ventaId: venta.id })]);
  await guardar(cambios);
  ultimaVenta = venta; carrito = [];
  render();
  return venta;
}

// =====================================================================
// TICKET (impresora térmica 58 / 80 mm)
// =====================================================================
function htmlTicket(v, prueba = false) {
  const c = S.config, w = DISP.ancho === 58 ? 48 : 72;
  const fila = (a, b, cls = '') => `<div class="f ${cls}"><span>${a}</span><span>${b}</span></div>`;
  const items = v.items.map(i => `<div class="it">${esc(i.nombre)}</div>` +
    fila(i.importe != null ? `&nbsp;&nbsp;${cant(i.cant)} ${i.unidad === 'kg' ? 'kg' : 'u.'}` : `&nbsp;&nbsp;${cant(i.cant)} x ${plata(i.precio)}`, plata(sub(i)))).join('');
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Ticket</title><style>
    @page { size: ${DISP.ancho}mm auto; margin: 0; }
    * { box-sizing: border-box; }
    body { margin: 0; padding: 3mm 2mm; width: ${w}mm; font: ${DISP.ancho === 58 ? 11 : 12}px/1.35 'Courier New', monospace; color: #000; }
    .c { text-align: center; } .t { font-size: 1.35em; font-weight: bold; } .s { white-space: pre-line; }
    .f { display: flex; justify-content: space-between; gap: 6px; } .f span:last-child { white-space: nowrap; }
    .g { font-weight: bold; font-size: 1.25em; } hr { border: 0; border-top: 1px dashed #000; margin: 5px 0; }
    .it { margin-top: 3px; }
  </style></head><body>
    <div class="c t">${esc(c.negocio)}</div>
    ${c.ticketEncabezado ? `<div class="c s">${esc(c.ticketEncabezado)}</div>` : ''}
    <hr>
    ${fila('Ticket ' + (prueba ? 'DE PRUEBA' : nroTicket(v)), '')}
    ${fila(fechaHora(v.fecha), '')}
    <hr>${items}<hr>
    ${fila('TOTAL', plata(v.total), 'g')}
    ${v.efectivo ? fila('Efectivo', plata(v.medio === 'efectivo' ? v.recibido : v.efectivo)) : ''}
    ${v.transferencia ? fila('Transferencia', plata(v.transferencia)) : ''}
    ${v.vuelto > 0 ? fila('Vuelto', plata(v.vuelto)) : ''}
    ${v.anulada ? '<hr><div class="c t">ANULADA</div>' : ''}
    <hr>
    ${c.ticketPie ? `<div class="c s">${esc(c.ticketPie)}</div>` : ''}
    <div class="c" style="margin-top:4px;font-size:.85em">Comprobante no válido como factura</div>
  </body></html>`;
}
function imprimirTicket(v, prueba = false) {
  const f = document.createElement('iframe');
  f.setAttribute('aria-hidden', 'true');
  f.className = 'marco-ticket';
  document.body.appendChild(f);
  const d = f.contentDocument; d.open(); d.write(htmlTicket(v, prueba)); d.close();
  setTimeout(() => { try { f.contentWindow.focus(); f.contentWindow.print(); } finally { setTimeout(() => { f.remove(); enfocarEscaner(); }, 1000); } }, 150);
}

// =====================================================================
// PRODUCTOS
// =====================================================================
let filtroProd = '', filtroT;
VISTAS.productos = () => {
  const lst = filtroProd ? buscarProductos(filtroProd, 1e9) : activos().slice().sort((a, b) => a.nombre.localeCompare(b.nombre));
  const bajo = activos().filter(p => stk(p) <= (p.minimo || 0)).length;
  const valor = activos().reduce((a, p) => a + Math.max(0, stk(p)) * (p.costo || 0), 0);
  return `<div class="encabezado"><div><h1>Productos</h1><p class="sub">Pasá un producto por el lector para buscarlo o darlo de alta.</p></div>
    <div class="fila"><button class="btn" data-acc="importarCSV">Importar desde Excel (CSV)</button><button class="btn primario" data-acc="nuevoProducto">Nuevo producto</button></div></div>
    <div class="kpis">
      <div class="kpi"><div class="label">Productos</div><div class="valor">${activos().length}</div></div>
      <div class="kpi ${bajo ? 'alerta' : 'ok'}"><div class="label">En o bajo el mínimo</div><div class="valor">${bajo}</div></div>
      <div class="kpi"><div class="label">Stock valorizado a costo</div><div class="valor">${plata(valor)}</div></div>
    </div>
    <form data-form="buscarProd" class="escaner"><input id="scan" value="${esc(filtroProd)}" autocomplete="off" placeholder="Código de barras, código interno o nombre…" data-cambio="filtroProd"><button class="btn">Buscar</button></form>
    <div class="tabla-caja"><table>
      <thead><tr><th>Interno</th><th>Código de barras</th><th>Producto</th><th>Rubro</th><th>Proveedor</th><th class="num">Costo</th><th class="num">Precio</th><th class="num">Margen</th><th class="num">Stock</th><th class="num">Mín.</th></tr></thead>
      <tbody>${lst.map(p => {
        const margen = p.costo > 0 ? ((p.precio / p.costo - 1) * 100) : null;
        const st = stk(p);
        const chip = st <= 0 ? 'peligro' : st <= (p.minimo || 0) ? 'alerta' : '';
        return `<tr class="clic" data-acc="editarProducto" data-id="${esc(p.id)}">
          <td class="mono"><b>${esc(p.interno || '')}</b></td><td class="mono">${esc(p.codigo)}</td><td><b>${esc(p.nombre)}</b>${p.porPrecio ? ' <span class="chip info">por importe</span>' : ''}</td><td>${esc(p.rubro || '')}</td><td>${esc(p.proveedor || '')}</td>
          <td class="num">${plata(p.costo)}</td><td class="num">${plata(p.precio)}${p.unidad === 'kg' ? '<span class="suave">/kg</span>' : ''}</td><td class="num">${margen === null ? '—' : margen.toFixed(0) + ' %'}</td>
          <td class="num">${chip ? `<span class="chip ${chip}">${cant(st)}</span>` : cant(st)}${p.unidad === 'kg' ? ' <span class="suave">kg</span>' : ''}</td><td class="num">${cant(p.minimo || 0)}</td></tr>`;
      }).join('') || `<tr><td colspan="9" class="vacio">${filtroProd ? 'Nada coincide con la búsqueda' : 'Todavía no cargaste productos'}</td></tr>`}</tbody>
    </table></div>`;
};
DESPUES.productos = () => { const s = $('#scan'); s.focus(); s.setSelectionRange(s.value.length, s.value.length); };
FORMS.buscarProd = () => {
  clearTimeout(filtroT);
  const t = $('#scan').value.trim();
  const p = prodPorCodigo(t);
  if (p) { filtroProd = ''; return formProducto(p); }
  if (/^\d{4,}$/.test(t) && !buscarProductos(t).length) { filtroProd = ''; return formProducto({ codigo: t }); }
  filtroProd = t; render();
};
CAMBIOS.filtroProd = el => { clearTimeout(filtroT); filtroT = setTimeout(() => { filtroProd = el.value.trim(); render(); }, 250); };
ACC.nuevoProducto = () => formProducto({});
ACC.editarProducto = el => formProducto(prodPorId(el.dataset.id));

function formProducto(p, alGuardar) {
  const nuevo = !p.id;
  const margen = p.costo > 0 && p.precio ? ((p.precio / p.costo - 1) * 100).toFixed(1) : '';
  const stockActual = nuevo ? 0 : stk(p);
  let guardado = null;
  abrirModal(`<h2>${nuevo ? 'Nuevo producto' : 'Editar producto'}</h2>
    <form id="form-prod" class="campos">
      <label class="campo"><span>Código de barras</span><input name="codigo" value="${esc(p.codigo || '')}" ${p.codigo ? '' : 'autofocus'} autocomplete="off" placeholder="Pasalo por el lector"></label>
      <label class="campo"><span>Código interno</span><input name="interno" value="${esc(p.interno ?? (nuevo ? siguienteInterno() : ''))}" autocomplete="off" placeholder="Ej. 15"></label>
      <label class="campo"><span>Nombre</span><input name="nombre" value="${esc(p.nombre || '')}" required ${p.codigo && nuevo ? 'autofocus' : ''}></label>
      <label class="campo"><span>Rubro</span><input name="rubro" list="dl-rubros" value="${esc(p.rubro || '')}"></label>
      <label class="campo"><span>Proveedor</span><input name="proveedor" list="dl-prov" value="${esc(p.proveedor || '')}"></label>
      <label class="campo"><span>Se vende por</span><select name="unidad"><option value="u" ${p.unidad !== 'kg' ? 'selected' : ''}>Unidad</option><option value="kg" ${p.unidad === 'kg' ? 'selected' : ''}>Kilo</option></select></label>
      <label class="campo check"><input type="checkbox" name="porPrecio" ${p.porPrecio ? 'checked' : ''}><span>Se cobra por importe<small>Al venderlo ponés cuánto cobrar (ej. $3000 de salame) y descuenta los kilos solo.</small></span></label>
      <label class="campo"><span>Costo <small class="suf">${p.unidad === 'kg' ? 'por kg' : ''}</small></span><input name="costo" type="number" step="0.01" min="0" value="${p.costo ?? ''}"></label>
      <label class="campo"><span>Margen %</span><input name="margen" type="number" step="0.1" value="${margen}"></label>
      <label class="campo"><span>Precio de venta <small class="suf">${p.unidad === 'kg' ? 'por kg' : ''}</small></span><input name="precio" type="number" step="0.01" min="0" value="${p.precio ?? ''}" required></label>
      <label class="campo"><span>${nuevo ? 'Stock inicial' : 'Stock actual'}</span><input name="stock" type="number" step="any" value="${stockActual}"></label>
      <label class="campo"><span>Stock mínimo</span><input name="minimo" type="number" step="any" min="0" value="${p.minimo ?? 0}"></label>
      <label class="campo"><span>Unidades por bulto</span><input name="bulto" type="number" step="1" min="1" value="${p.bulto || 1}"></label>
      <div class="acciones ancho">
        ${nuevo ? '' : '<button type="button" class="btn peligro" id="baja">Dar de baja</button><span class="espacio"></span>'}
        <button type="button" class="btn fantasma" data-acc="cerrarModal">Cancelar</button><button class="btn primario">Guardar</button>
      </div>
    </form>
    <datalist id="dl-rubros">${lista('rubro').map(x => `<option value="${esc(x)}">`).join('')}</datalist>
    <datalist id="dl-prov">${lista('proveedor').map(x => `<option value="${esc(x)}">`).join('')}</datalist>`, m => {
    const f = $('#form-prod', m);
    f.codigo.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); f.nombre.focus(); } });
    f.costo.oninput = f.margen.oninput = () => { const c = numero(f.costo.value), mg = numero(f.margen.value); if (c > 0 && f.margen.value !== '') f.precio.value = r2(c * (1 + mg / 100)); };
    f.precio.oninput = () => { const c = numero(f.costo.value), pr = numero(f.precio.value); if (c > 0 && pr > 0) f.margen.value = ((pr / c - 1) * 100).toFixed(1); };
    f.unidad.onchange = () => { m.querySelectorAll('.suf').forEach(s => { s.textContent = f.unidad.value === 'kg' ? 'por kg' : ''; }); if (f.unidad.value === 'kg') f.porPrecio.checked = true; };
    const baja = $('#baja', m);
    if (baja) baja.onclick = async () => {
      await guardar([['productos', { ...p, activo: false }]]);
      cerrarModal(); aviso('Producto dado de baja'); render();
    };
    f.onsubmit = async e => {
      e.preventDefault();
      const d = Object.fromEntries(new FormData(f));
      const codigo = d.codigo.trim();
      const otro = codigo && S.productos.find(x => x.activo !== false && x.codigo === codigo && x.id !== p.id);
      if (otro) return aviso('Ese código ya es de "' + otro.nombre + '"', true);
      const interno = (d.interno || '').trim();
      const otroI = interno && S.productos.find(x => x.activo !== false && x.id !== p.id && String(x.interno || '').toLowerCase() === interno.toLowerCase());
      if (otroI) return aviso('El código interno ' + interno + ' ya es de "' + otroI.nombre + '"', true);
      const choca = interno && S.productos.find(x => x.activo !== false && x.id !== p.id && x.codigo === interno);
      if (choca) return aviso('El código interno ' + interno + ' es igual al código de barras de "' + choca.nombre + '"', true);
      const q = { ...p, id: p.id || uid(), codigo, interno, nombre: d.nombre.trim(), rubro: d.rubro.trim(), proveedor: d.proveedor.trim(), unidad: d.unidad, porPrecio: !!d.porPrecio,
        costo: r2(numero(d.costo)), precio: r2(numero(d.precio)), minimo: r3(numero(d.minimo)), bulto: Math.max(1, Math.round(numero(d.bulto)) || 1), activo: true };
      if (nuevo) q.creado = new Date().toISOString();
      const cambios = [['productos', q]];
      const dif = r3(numero(d.stock) - stockActual);
      if (dif !== 0) cambios.push(['movimientos', mov(q.id, nuevo ? 'inicial' : 'ajuste', dif, nuevo ? 'Stock inicial' : 'Ajuste manual')]);
      await guardar(cambios);
      guardado = q;
      cerrarModal(); aviso(nuevo ? 'Producto creado' : 'Producto guardado');
    };
  }, () => { if (alGuardar) alGuardar(guardado); else render(); });
}

// ----- importar CSV -----
ACC.importarCSV = () => {
  abrirModal(`<h2>Importar productos</h2>
    <p>Desde Excel: <b>Guardar como → CSV</b>. La primera fila tiene que tener los títulos. Columnas que reconoce:</p>
    <p class="mono chico">codigo · interno · nombre · precio · costo · stock · minimo · proveedor · rubro · bulto</p>
    <p class="suave">Si el código ya existe, actualiza ese producto. Las columnas que no estén se dejan como están.</p>
    <input type="file" id="archivo-csv" accept=".csv,.txt">
    <div class="acciones"><button class="btn fantasma" data-acc="cerrarModal">Cerrar</button></div>`, m => {
    $('#archivo-csv', m).onchange = async e => {
      const file = e.target.files[0]; if (!file) return;
      const buf = await file.arrayBuffer();
      let txt; try { txt = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { txt = new TextDecoder('windows-1252').decode(buf); }
      try { const r = await importarCSV(txt.replace(/^﻿/, '')); cerrarModal(); aviso(`Importados: ${r.nuevos} nuevos, ${r.actualizados} actualizados`); render(); }
      catch (err) { aviso(err.message, true); }
    };
  });
};
function partirCSV(txt) {
  const primera = txt.split(/\r?\n/)[0];
  const sep = (primera.match(/;/g) || []).length >= (primera.match(/,/g) || []).length ? ';' : ',';
  const filas = []; let fila = [], campo = '', comillas = false;
  for (let i = 0; i < txt.length; i++) {
    const c = txt[i];
    if (comillas) { if (c === '"') { if (txt[i + 1] === '"') { campo += '"'; i++; } else comillas = false; } else campo += c; }
    else if (c === '"') comillas = true;
    else if (c === sep) { fila.push(campo); campo = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && txt[i + 1] === '\n') i++; fila.push(campo); filas.push(fila); fila = []; campo = ''; }
    else campo += c;
  }
  if (campo || fila.length) { fila.push(campo); filas.push(fila); }
  return filas.filter(f => f.some(x => x.trim()));
}
async function importarCSV(txt) {
  const filas = partirCSV(txt);
  if (filas.length < 2) throw new Error('El archivo no tiene filas');
  const cab = filas[0].map(h => normal(h).replace(/[^a-z]/g, ''));
  const alias = { codigo: ['codigo', 'cod', 'codigodebarras', 'ean', 'barras'], interno: ['interno', 'codigointerno', 'codint', 'plu', 'sku'], nombre: ['nombre', 'descripcion', 'producto', 'articulo'], precio: ['precio', 'precioventa', 'venta', 'pvp'], costo: ['costo', 'preciocosto', 'compra'], stock: ['stock', 'cantidad', 'existencia'], minimo: ['minimo', 'stockminimo', 'min'], proveedor: ['proveedor', 'prov'], rubro: ['rubro', 'categoria', 'familia'], bulto: ['bulto', 'unidadesporbulto', 'uxb'] };
  const col = {};
  for (const [k, al] of Object.entries(alias)) { const i = cab.findIndex(h => al.includes(h)); if (i >= 0) col[k] = i; }
  if (col.nombre === undefined && col.codigo === undefined) throw new Error('No encontré columnas "codigo" ni "nombre" en la primera fila');
  const cambios = []; let nuevos = 0, actualizados = 0;
  const ahora = new Date().toISOString();
  const vistos = new Map();
  for (const f of filas.slice(1)) {
    const v = k => col[k] === undefined ? undefined : (f[col[k]] ?? '').trim();
    const codigo = v('codigo') || '', interno = v('interno') || '';
    const existente = (codigo ? (vistos.get(codigo) || prodPorCodigo(codigo)) : null) || (interno ? (vistos.get('#' + interno) || prodPorCodigo(interno)) : null);
    if (!existente && !v('nombre')) continue;
    const q = existente ? { ...existente } : { id: uid(), codigo, nombre: '', rubro: '', proveedor: '', costo: 0, precio: 0, minimo: 0, bulto: 1, unidad: 'u', activo: true, creado: ahora };
    if (v('nombre')) q.nombre = v('nombre');
    if (interno) q.interno = interno;
    for (const k of ['rubro', 'proveedor']) if (v(k) !== undefined) q[k] = v(k);
    for (const k of ['costo', 'precio']) if (v(k)) q[k] = r2(numero(v(k)));
    if (v('minimo')) q.minimo = r3(numero(v('minimo')));
    if (v('bulto')) q.bulto = Math.max(1, Math.round(numero(v('bulto'))));
    cambios.push(['productos', q]);
    if (v('stock')) {
      const previo = existente && POS.productos.has(existente.id) ? stk(existente) : 0;
      const dif = r3(numero(v('stock')) - previo);
      if (dif) cambios.push(['movimientos', mov(q.id, existente ? 'ajuste' : 'inicial', dif, 'Importación CSV')]);
    }
    if (codigo) vistos.set(codigo, q);
    if (interno) vistos.set('#' + interno, q);
    if (existente) actualizados++; else nuevos++;
  }
  for (let i = 0; i < cambios.length; i += 400) await guardar(cambios.slice(i, i + 400));
  return { nuevos, actualizados };
}

// =====================================================================
// INGRESO DE MERCADERÍA
// =====================================================================
const ingreso = { lineas: [], proveedor: '', comprobante: '' };
VISTAS.ingreso = () => {
  const total = ingreso.lineas.reduce((a, l) => a + l.cant * l.costo, 0);
  const d = esDueno();
  return `<div class="encabezado"><div><h1>Ingreso de mercadería</h1><p class="sub">Pasá cada producto que llegó por el lector. Suma al stock${d ? ' y actualiza el costo' : ''}.</p></div></div>
    <div class="campos" style="margin-bottom:12px">
      <label class="campo"><span>Proveedor</span><input list="dl-prov-i" value="${esc(ingreso.proveedor)}" data-cambio="ingProv"></label>
      <label class="campo"><span>Factura / remito (opcional)</span><input value="${esc(ingreso.comprobante)}" data-cambio="ingComp"></label>
    </div>
    <datalist id="dl-prov-i">${lista('proveedor').map(x => `<option value="${esc(x)}">`).join('')}</datalist>
    <form class="escaner" data-form="escanearIngreso"><input id="scan" autocomplete="off" placeholder="Código o nombre  (12*código = 12 unidades)"><button class="btn primario">Agregar</button></form>
    <div class="tabla-caja"><table>
      <thead><tr><th>Producto</th><th class="num">Stock hoy</th><th class="num">Cantidad</th>${d ? '<th class="num">Costo unit.</th><th class="num">Subtotal</th>' : ''}<th></th></tr></thead>
      <tbody>${ingreso.lineas.map((l, i) => { const p = prodPorId(l.productoId); return `<tr>
        <td><b>${esc(p.nombre)}</b><div class="suave mono chico">${esc(codTxt(p))}</div></td>
        <td class="num">${cant(stk(p))}</td>
        <td class="num"><input class="cant-in" type="number" step="any" min="0" value="${l.cant}" data-cambio="ingCant" data-i="${i}"> <span class="suave">${unidadTxt(p)}</span></td>
        ${d ? `<td class="num"><input class="cant-in ancho-imp" type="number" step="0.01" min="0" value="${l.costo}" data-cambio="ingCosto" data-i="${i}"></td><td class="num">${plata(l.cant * l.costo)}</td>` : ''}
        <td><button class="btn chico fantasma" data-acc="ingQuitar" data-i="${i}">✕</button></td></tr>`; }).reverse().join('') || `<tr><td colspan="${d ? 6 : 4}" class="vacio">Todavía no pasaste productos</td></tr>`}</tbody>
      ${ingreso.lineas.length && d ? `<tfoot><tr><td colspan="4">Total a costo</td><td class="num">${plata(total)}</td><td></td></tr></tfoot>` : ''}
    </table></div>
    <div class="fila" style="margin-top:14px;justify-content:flex-end">
      <button class="btn fantasma" data-acc="ingVaciar" ${ingreso.lineas.length ? '' : 'disabled'}>Vaciar</button>
      <button class="btn acento" data-acc="ingConfirmar" ${ingreso.lineas.length ? '' : 'disabled'}>Confirmar ingreso</button>
    </div>`;
};
DESPUES.ingreso = () => { enfocarEscaner(); activarDesplegable((p, n) => agregarIngreso(p, n)); };
function agregarIngreso(p, n) {
  const l = ingreso.lineas.find(x => x.productoId === p.id);
  if (l) { l.cant = r3(l.cant + n); ingreso.lineas.push(ingreso.lineas.splice(ingreso.lineas.indexOf(l), 1)[0]); }
  else ingreso.lineas.push({ productoId: p.id, cant: n, costo: p.costo || 0 });
  if (!ingreso.proveedor && p.proveedor) ingreso.proveedor = p.proveedor;
  render();
}
FORMS.escanearIngreso = () => {
  const inp = $('#scan'); const { n, t } = leerCantidadYTexto(inp.value); inp.value = '';
  if (!t) return;
  const p = prodPorCodigo(t);
  if (p) return agregarIngreso(p, n);
  const enc = buscarProductos(t);
  if (enc.length === 1) return agregarIngreso(enc[0], n);
  if (enc.length > 1) {
    return abrirModal(`<h2>¿Cuál?</h2><div class="resultados">${enc.map(x => `<button class="btn resultado" data-id="${esc(x.id)}"><span><b>${esc(x.nombre)}</b> <span class="suave mono">${esc(codTxt(x))}</span></span></button>`).join('')}</div>
      <div class="acciones"><button class="btn fantasma" data-acc="cerrarModal">Cancelar</button></div>`,
      m => m.querySelectorAll('[data-id]').forEach(b => b.onclick = () => { cerrarModal(); agregarIngreso(prodPorId(b.dataset.id), n); }));
  }
  if (!esDueno()) return aviso('Ese producto no está cargado. Avisale al dueño.', true);
  formProducto({ codigo: /^\d+$/.test(t) ? t : '', nombre: /^\d+$/.test(t) ? '' : t, proveedor: ingreso.proveedor }, p2 => { if (p2) agregarIngreso(p2, n); else render(); });
};
CAMBIOS.ingProv = el => { ingreso.proveedor = el.value.trim(); };
CAMBIOS.ingComp = el => { ingreso.comprobante = el.value.trim(); };
CAMBIOS.ingCant = el => { const l = ingreso.lineas[+el.dataset.i]; const v = r3(numero(el.value)); if (v <= 0) ingreso.lineas.splice(+el.dataset.i, 1); else l.cant = v; render(); };
CAMBIOS.ingCosto = el => { ingreso.lineas[+el.dataset.i].costo = r2(numero(el.value)); render(); };
ACC.ingQuitar = el => { ingreso.lineas.splice(+el.dataset.i, 1); render(); };
ACC.ingVaciar = async () => { if (await confirmar('Vaciar el ingreso', 'Se borran las líneas que pasaste (no toca el stock).', 'Vaciar')) { ingreso.lineas = []; render(); } };
ACC.ingConfirmar = async () => {
  const n = ingreso.lineas.length;
  if (!await confirmar('Confirmar ingreso', `Se suman <b>${n}</b> productos al stock${ingreso.proveedor ? ' de <b>' + esc(ingreso.proveedor) + '</b>' : ''}.`, 'Sumar al stock')) return;
  const nota = 'Ingreso' + (ingreso.proveedor ? ' ' + ingreso.proveedor : '') + (ingreso.comprobante ? ' · ' + ingreso.comprobante : '');
  const cambios = [];
  for (const l of ingreso.lineas) {
    const p = prodPorId(l.productoId);
    const q = { ...p };
    let cambia = false;
    if (esDueno() && l.costo > 0 && l.costo !== p.costo) { q.costo = l.costo; cambia = true; }
    if (ingreso.proveedor && !p.proveedor) { q.proveedor = ingreso.proveedor; cambia = true; }
    if (cambia) cambios.push(['productos', q]);
    cambios.push(['movimientos', mov(p.id, 'ingreso', l.cant, nota, { costo: l.costo })]);
  }
  await guardar(cambios);
  ingreso.lineas = []; ingreso.comprobante = '';
  aviso('Stock actualizado'); render();
};

// =====================================================================
// SUGERIDO DE COMPRA
// =====================================================================
let sugProv = '';
function calcularSugerido(diasHist, diasCob) {
  const ahora = Date.now(), desde = ahora - diasHist * 864e5;
  const vendidas = new Map(); let primera = Infinity;
  for (const v of S.ventas) {
    if (v.anulada) continue;
    const t = Date.parse(v.fecha); if (t < primera) primera = t;
    if (t < desde) continue;
    for (const it of v.items) if (it.productoId) vendidas.set(it.productoId, (vendidas.get(it.productoId) || 0) + it.cant);
  }
  // si el negocio tiene menos historia que la pedida, se promedia sobre los días reales
  const dias = primera === Infinity ? diasHist : Math.max(1, Math.min(diasHist, Math.ceil((ahora - primera) / 864e5)));
  const filas = activos().map(p => {
    const vend = r3(vendidas.get(p.id) || 0), prom = vend / dias, st = stk(p);
    const objetivo = Math.max(prom * diasCob, p.minimo || 0);
    let sug = Math.max(0, Math.ceil(objetivo - st));
    const bulto = p.bulto || 1;
    if (sug > 0 && bulto > 1) sug = Math.ceil(sug / bulto) * bulto;
    return { p, st, vend, prom, sug, diasStock: prom > 0 ? Math.max(0, st) / prom : null, importe: sug * (p.costo || 0) };
  }).filter(r => r.sug > 0);
  filas.sort((a, b) => (a.p.proveedor || 'zzz').localeCompare(b.p.proveedor || 'zzz') || (a.diasStock ?? 1e9) - (b.diasStock ?? 1e9));
  return { filas, dias };
}
const bultosTxt = r => { const b = r.sug / (r.p.bulto || 1); return b + (b === 1 ? ' bulto' : ' bultos'); };
VISTAS.sugerido = () => {
  const { diasHistoria: dh, diasCobertura: dc } = S.config;
  const { filas: todas, dias } = calcularSugerido(dh, dc);
  const provs = [...new Set(todas.map(r => r.p.proveedor || 'Sin proveedor'))];
  const filas = sugProv ? todas.filter(r => (r.p.proveedor || 'Sin proveedor') === sugProv) : todas;
  const total = filas.reduce((a, r) => a + r.importe, 0);
  const urgentes = filas.filter(r => r.st <= 0 || (r.diasStock !== null && r.diasStock < 2)).length;
  return `<div class="encabezado"><div><h1>Sugerido de compra</h1><p class="sub">Según lo vendido en los últimos <b>${dias}</b> días, para tener stock para <b>${dc}</b> días (o el mínimo de cada producto).</p></div>
    <div class="fila"><button class="btn" data-acc="sugWhatsapp" ${filas.length ? '' : 'disabled'}>Copiar para WhatsApp</button><button class="btn" data-acc="sugCSV" ${filas.length ? '' : 'disabled'}>Descargar Excel (CSV)</button><button class="btn primario" data-acc="sugImprimir" ${filas.length ? '' : 'disabled'}>Imprimir</button></div></div>
    <div class="card fila" style="margin-bottom:14px">
      <label class="campo"><span>Días de venta a mirar</span><input type="number" min="1" step="1" value="${dh}" data-cambio="sugHist" style="width:140px"></label>
      <label class="campo"><span>Días a cubrir</span><input type="number" min="1" step="1" value="${dc}" data-cambio="sugCob" style="width:140px"></label>
      <label class="campo"><span>Proveedor</span><select data-cambio="sugProv" style="min-width:200px"><option value="">Todos</option>${provs.map(x => `<option ${x === sugProv ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select></label>
    </div>
    <div class="kpis">
      <div class="kpi"><div class="label">Productos a pedir</div><div class="valor">${filas.length}</div></div>
      <div class="kpi ${urgentes ? 'peligro' : 'ok'}"><div class="label">Urgentes (menos de 2 días)</div><div class="valor">${urgentes}</div></div>
      <div class="kpi fuerte"><div class="label">Compra estimada a costo</div><div class="valor">${plata(total)}</div></div>
    </div>
    <div class="tabla-caja"><table>
      <thead><tr><th>Producto</th><th>Proveedor</th><th class="num">Stock</th><th class="num">Vendido</th><th class="num">Prom./día</th><th class="num">Le alcanza</th><th class="num">Pedir</th><th class="num">Costo est.</th></tr></thead>
      <tbody>${filas.map(r => {
        const ds = r.diasStock;
        const chip = r.st <= 0 ? '<span class="chip peligro">sin stock</span>' : ds === null ? '<span class="chip neutro">bajo mínimo</span>' : `<span class="chip ${ds < 2 ? 'peligro' : ds < dc ? 'alerta' : 'ok'}">${ds.toFixed(1).replace('.', ',')} días</span>`;
        return `<tr><td><b>${esc(r.p.nombre)}</b><div class="suave mono chico">${esc(codTxt(r.p))}</div></td><td>${esc(r.p.proveedor || '—')}</td>
          <td class="num">${cant(r.st)}</td><td class="num">${cant(r.vend)}</td><td class="num">${r.prom.toFixed(1).replace('.', ',')}</td><td class="num">${chip}</td>
          <td class="num"><b>${cant(r.sug)}</b> <span class="suave">${unidadTxt(r.p)}</span>${(r.p.bulto || 1) > 1 ? `<div class="suave chico">${bultosTxt(r)}</div>` : ''}</td><td class="num">${plata(r.importe)}</td></tr>`;
      }).join('') || '<tr><td colspan="8" class="vacio">No hay nada para pedir con estos parámetros</td></tr>'}</tbody>
    </table></div>`;
};
const guardarConfig = cambios => guardar([['config', Object.assign({}, S.config, cambios)]]);
CAMBIOS.sugHist = async el => { await guardarConfig({ diasHistoria: Math.max(1, Math.round(numero(el.value)) || 30) }); render(); };
CAMBIOS.sugCob = async el => { await guardarConfig({ diasCobertura: Math.max(1, Math.round(numero(el.value)) || 7) }); render(); };
CAMBIOS.sugProv = el => { sugProv = el.value; render(); };
function filasSugeridoActual() { const { filas } = calcularSugerido(S.config.diasHistoria, S.config.diasCobertura); return sugProv ? filas.filter(r => (r.p.proveedor || 'Sin proveedor') === sugProv) : filas; }
ACC.sugWhatsapp = async () => {
  const grupos = {};
  for (const r of filasSugeridoActual()) (grupos[r.p.proveedor || 'Sin proveedor'] ||= []).push(r);
  const txt = Object.entries(grupos).map(([prov, rs]) => `*Pedido ${S.config.negocio} — ${prov}*\n` + rs.map(r => `• ${(r.p.bulto || 1) > 1 ? bultosTxt(r) + ' (' + r.sug + ' ' + unidadTxt(r.p) + ')' : r.sug + ' ' + unidadTxt(r.p)} ${r.p.nombre}`).join('\n')).join('\n\n');
  await copiar(txt); aviso('Pedido copiado: pegalo en WhatsApp');
};
ACC.sugCSV = () => {
  const filas = [['Proveedor', 'Código', 'Producto', 'Stock', 'Vendido', 'Promedio por día', 'Pedir', 'Bultos', 'Costo unitario', 'Costo estimado']]
    .concat(filasSugeridoActual().map(r => [r.p.proveedor || '', r.p.codigo, r.p.nombre, r.st, r.vend, r2(r.prom), r.sug, r.sug / (r.p.bulto || 1), r.p.costo || 0, r2(r.importe)]));
  descargar('sugerido-compra-' + hoy() + '.csv', aCSV(filas), 'text/csv');
};
ACC.sugImprimir = () => {
  const fs = filasSugeridoActual();
  imprimir(`<h1>${esc(S.config.negocio)} — Sugerido de compra</h1><p>${fechaHora(new Date().toISOString())} · ${S.config.diasCobertura} días a cubrir${sugProv ? ' · ' + esc(sugProv) : ''}</p>
    <table><thead><tr><th>Proveedor</th><th>Código</th><th>Producto</th><th>Stock</th><th>Pedir</th><th>Costo est.</th></tr></thead>
    <tbody>${fs.map(r => `<tr><td>${esc(r.p.proveedor || '')}</td><td>${esc(r.p.codigo)}</td><td>${esc(r.p.nombre)}</td><td>${cant(r.st)}</td><td><b>${cant(r.sug)}</b></td><td>${plata(r.importe)}</td></tr>`).join('')}</tbody>
    <tfoot><tr><td colspan="5">Total</td><td>${plata(fs.reduce((a, r) => a + r.importe, 0))}</td></tr></tfoot></table>`);
};

// =====================================================================
// CAJA (una por puesto)
// =====================================================================
function resumenCaja(c) {
  const ventas = S.ventas.filter(v => v.cajaId === c.id && !v.anulada);
  const efectivo = r2(ventas.reduce((a, v) => a + v.efectivo, 0));
  const transferencia = r2(ventas.reduce((a, v) => a + v.transferencia, 0));
  const egresos = r2((c.egresos || []).reduce((a, e) => a + e.monto, 0));
  const esperado = r2(c.inicial + efectivo - egresos);
  const anuladas = S.ventas.filter(v => v.cajaId === c.id && v.anulada).length;
  return { ventas: ventas.length, efectivo, transferencia, total: r2(efectivo + transferencia), egresos, esperado, anuladas };
}
let pendienteTrasAbrir = null;
function pedirAperturaCaja(despues) {
  const ult = S.cajas.filter(c => c.cerrada && c.puesto === DISP.puesto).sort((a, b) => b.cerrada.localeCompare(a.cerrada))[0];
  abrirModal(`<h2>Abrir caja${DISP.puesto !== 1 ? ' · puesto ' + DISP.puesto : ''}</h2><p class="suave">¿Con cuánto efectivo arrancás?${ult ? ` La caja anterior cerró con <b class="mono">${plata(ult.contado)}</b> contados.` : ''}</p>
    <form data-form="abrirCaja" class="grilla"><label class="campo"><span>Efectivo inicial</span><input name="inicial" type="number" step="0.01" min="0" value="0" autofocus></label>
    <div class="acciones"><button type="button" class="btn fantasma" data-acc="cerrarModal">Cancelar</button><button class="btn primario">Abrir caja</button></div></form>`);
  pendienteTrasAbrir = despues || null;
}
FORMS.abrirCaja = async f => {
  if (cajaAbierta()) return cerrarModal();
  const c = { id: uid(), puesto: DISP.puesto, abierta: new Date().toISOString(), inicial: r2(numero(f.inicial.value)), egresos: [], cerrada: null, usuario: EMAIL };
  await guardar([['cajas', c]]);
  const sig = pendienteTrasAbrir; pendienteTrasAbrir = null;
  cerrarModal(); aviso('Caja abierta'); render();
  if (sig) sig();
};
VISTAS.caja = () => {
  const c = cajaAbierta();
  const otras = S.cajas.filter(x => !x.cerrada && x.puesto !== DISP.puesto);
  const historial = S.cajas.filter(x => x.cerrada).sort((a, b) => b.cerrada.localeCompare(a.cerrada)).slice(0, 40);
  const tablaHist = `<h2 style="margin-top:24px">Cierres anteriores</h2><div class="tabla-caja"><table>
    <thead><tr><th>Puesto</th><th>Apertura</th><th>Cierre</th><th class="num">Ventas</th><th class="num">Efectivo</th><th class="num">Transferencia</th><th class="num">Contado</th><th class="num">Diferencia</th></tr></thead>
    <tbody>${historial.map(x => { const d = x.diferencia; return `<tr class="clic" data-acc="verCierre" data-id="${esc(x.id)}"><td class="mono">${x.puesto || 1}</td><td>${fechaHora(x.abierta)}</td><td>${fechaHora(x.cerrada)}</td><td class="num">${x.resumen.ventas}</td><td class="num">${plata(x.resumen.efectivo)}</td><td class="num">${plata(x.resumen.transferencia)}</td><td class="num">${plata(x.contado)}</td><td class="num"><span class="chip ${Math.abs(d) < 0.01 ? 'ok' : d < 0 ? 'peligro' : 'alerta'}">${plata(d)}</span></td></tr>`; }).join('') || '<tr><td colspan="8" class="vacio">Todavía no cerraste ninguna caja</td></tr>'}</tbody></table></div>`;
  const otrasTxt = otras.length ? `<p class="nota">También ${otras.length === 1 ? 'está abierta la caja del puesto' : 'están abiertas las cajas de los puestos'} ${otras.map(x => x.puesto).join(', ')}.</p>` : '';
  if (!c) return `<div class="encabezado"><div><h1>Caja${DISP.puesto !== 1 ? ' · puesto ' + DISP.puesto : ''}</h1><p class="sub">La caja de este puesto está cerrada.</p></div><button class="btn acento" data-acc="abrirCaja">Abrir caja</button></div>${otrasTxt}${tablaHist}`;
  const r = resumenCaja(c);
  return `<div class="encabezado"><div><h1>Caja${DISP.puesto !== 1 ? ' · puesto ' + DISP.puesto : ''}</h1><p class="sub">Abierta el ${fechaHora(c.abierta)}</p></div>
      <div class="fila"><button class="btn" data-acc="egreso">Registrar retiro / gasto</button><button class="btn acento" data-acc="cerrarCaja">Cerrar caja</button></div></div>
    ${otrasTxt}
    <div class="kpis">
      <div class="kpi"><div class="label">Efectivo inicial</div><div class="valor">${plata(c.inicial)}</div></div>
      <div class="kpi"><div class="label">Ventas en efectivo</div><div class="valor">${plata(r.efectivo)}</div></div>
      <div class="kpi"><div class="label">Retiros y gastos</div><div class="valor">${plata(r.egresos)}</div></div>
      <div class="kpi fuerte"><div class="label">Tiene que haber en caja</div><div class="valor">${plata(r.esperado)}</div></div>
    </div>
    <div class="kpis">
      <div class="kpi"><div class="label">Transferencias</div><div class="valor">${plata(r.transferencia)}</div></div>
      <div class="kpi"><div class="label">Total vendido</div><div class="valor">${plata(r.total)}</div></div>
      <div class="kpi"><div class="label">Cantidad de ventas</div><div class="valor">${r.ventas}</div></div>
      <div class="kpi ${r.anuladas ? 'alerta' : ''}"><div class="label">Ventas anuladas</div><div class="valor">${r.anuladas}</div></div>
    </div>
    ${(c.egresos || []).length ? `<h2>Retiros y gastos</h2><div class="tabla-caja"><table><thead><tr><th>Hora</th><th>Motivo</th><th class="num">Monto</th></tr></thead>
      <tbody>${c.egresos.map(e => `<tr><td class="mono">${hora(e.fecha)}</td><td>${esc(e.motivo)}</td><td class="num">${plata(e.monto)}</td></tr>`).join('')}</tbody></table></div>` : ''}
    ${tablaHist}`;
};
ACC.abrirCaja = () => pedirAperturaCaja();
ACC.egreso = () => abrirModal(`<h2>Retiro o gasto de efectivo</h2>
  <form data-form="egreso" class="campos"><label class="campo"><span>Monto</span><input name="monto" type="number" step="0.01" min="0.01" required autofocus></label>
  <label class="campo"><span>Motivo</span><input name="motivo" placeholder="Pago proveedor, retiro, limpieza…" required></label>
  <div class="acciones ancho"><button type="button" class="btn fantasma" data-acc="cerrarModal">Cancelar</button><button class="btn primario">Registrar</button></div></form>`);
FORMS.egreso = async f => {
  const c = { ...cajaAbierta() };
  c.egresos = [...(c.egresos || []), { fecha: new Date().toISOString(), monto: r2(numero(f.monto.value)), motivo: f.motivo.value.trim(), usuario: EMAIL }];
  await guardar([['cajas', c]]);
  cerrarModal(); aviso('Registrado'); render();
};
ACC.cerrarCaja = () => {
  const c = cajaAbierta(); const r = resumenCaja(c);
  abrirModal(`<h2>Cerrar caja</h2>
    <div class="kpis" style="margin:8px 0 14px">
      <div class="kpi"><div class="label">Tiene que haber (efectivo)</div><div class="valor">${plata(r.esperado)}</div></div>
      <div class="kpi"><div class="label">Transferencias</div><div class="valor">${plata(r.transferencia)}</div></div>
    </div>
    <form id="form-cierre" class="grilla">
      <label class="campo"><span>Efectivo contado en la caja</span><input name="contado" type="number" step="0.01" min="0" required autofocus></label>
      <div id="dif"></div>
      <label class="campo"><span>Nota (opcional)</span><input name="nota"></label>
      <div class="acciones"><button type="button" class="btn fantasma" data-acc="cerrarModal">Cancelar</button><button class="btn acento">Cerrar caja</button></div>
    </form>`, m => {
    const f = $('#form-cierre', m);
    f.oninput = () => {
      if (f.contado.value === '') { $('#dif', m).innerHTML = ''; return; }
      const d = r2(numero(f.contado.value) - r.esperado);
      $('#dif', m).innerHTML = `<div class="label">${Math.abs(d) < 0.01 ? 'Diferencia' : d < 0 ? 'Falta' : 'Sobra'}</div><div class="dif" style="color:var(--${Math.abs(d) < 0.01 ? 'ok' : d < 0 ? 'bad' : 'warn'})">${plata(Math.abs(d))}</div>`;
    };
    f.onsubmit = async e => {
      e.preventDefault();
      const contado = r2(numero(f.contado.value));
      const res = resumenCaja(c);
      const cerrada = { ...c, cerrada: new Date().toISOString(), contado, diferencia: r2(contado - res.esperado), nota: f.nota.value.trim(), resumen: res, cerradaPor: EMAIL };
      await guardar([['cajas', cerrada]]);
      cerrarModal(); render(); verCierre(cerrada, true);
    };
  });
};
ACC.verCierre = el => verCierre(S.cajas[POS.cajas.get(el.dataset.id)]);
function htmlCierre(c) {
  const r = c.resumen;
  return `<h1>${esc(S.config.negocio)} — Cierre de caja${c.puesto && c.puesto !== 1 ? ' · puesto ' + c.puesto : ''}</h1>
    <p>Apertura: ${fechaHora(c.abierta)}<br>Cierre: ${fechaHora(c.cerrada)}</p>
    <table><tbody>
      <tr><td>Efectivo inicial</td><td class="num">${plata(c.inicial)}</td></tr>
      <tr><td>Ventas en efectivo</td><td class="num">${plata(r.efectivo)}</td></tr>
      <tr><td>Retiros y gastos</td><td class="num">− ${plata(r.egresos)}</td></tr>
      <tr><td><b>Efectivo esperado</b></td><td class="num"><b>${plata(r.esperado)}</b></td></tr>
      <tr><td><b>Efectivo contado</b></td><td class="num"><b>${plata(c.contado)}</b></td></tr>
      <tr><td><b>Diferencia</b></td><td class="num"><b>${plata(c.diferencia)}</b></td></tr>
      <tr><td>Transferencias</td><td class="num">${plata(r.transferencia)}</td></tr>
      <tr><td>Total vendido</td><td class="num">${plata(r.total)}</td></tr>
      <tr><td>Cantidad de ventas</td><td class="num">${r.ventas}${r.anuladas ? ` (${r.anuladas} anuladas)` : ''}</td></tr>
    </tbody></table>
    ${(c.egresos || []).length ? `<p><b>Retiros y gastos</b></p><table><tbody>${c.egresos.map(e => `<tr><td>${hora(e.fecha)}</td><td>${esc(e.motivo)}</td><td class="num">${plata(e.monto)}</td></tr>`).join('')}</tbody></table>` : ''}
    ${c.nota ? `<p>Nota: ${esc(c.nota)}</p>` : ''}`;
}
function verCierre(c, recien = false) {
  abrirModal(`${recien ? '<div class="chip ok" style="margin-bottom:10px">Caja cerrada</div>' : ''}${htmlCierre(c)}
    <div class="acciones"><button class="btn" id="imp">Imprimir</button><button class="btn primario" data-acc="cerrarModal" autofocus>Listo</button></div>`,
    m => { $('#imp', m).onclick = () => imprimir(htmlCierre(c)); });
}

// =====================================================================
// VENTAS (historial)
// =====================================================================
let diaVentas = null;
VISTAS.ventas = () => {
  const dia = diaVentas || hoy();
  const vs = S.ventas.filter(v => v.dia === dia).sort((a, b) => b.fecha.localeCompare(a.fecha));
  const ok = vs.filter(v => !v.anulada);
  const tot = k => ok.reduce((a, v) => a + v[k], 0);
  const ganancia = ok.reduce((a, v) => a + v.items.reduce((b, i) => b + sub(i) - i.cant * (i.costo || 0), 0), 0);
  return `<div class="encabezado"><div><h1>Ventas</h1><p class="sub">Tocá una venta para ver el detalle, reimprimir el ticket o anularla.</p></div>
    <label class="campo"><span>Día</span><input type="date" value="${dia}" data-cambio="diaVentas"></label></div>
    <div class="kpis">
      <div class="kpi"><div class="label">Ventas</div><div class="valor">${ok.length}</div></div>
      <div class="kpi"><div class="label">Efectivo</div><div class="valor">${plata(tot('efectivo'))}</div></div>
      <div class="kpi"><div class="label">Transferencia</div><div class="valor">${plata(tot('transferencia'))}</div></div>
      <div class="kpi fuerte"><div class="label">Total</div><div class="valor">${plata(tot('total'))}</div></div>
      ${esDueno() ? `<div class="kpi"><div class="label">Ganancia bruta</div><div class="valor">${plata(ganancia)}</div></div>` : ''}
    </div>
    <div class="tabla-caja"><table>
      <thead><tr><th>Ticket</th><th>Hora</th><th>Productos</th><th>Medio</th><th class="num">Total</th></tr></thead>
      <tbody>${vs.map(v => `<tr class="clic ${v.anulada ? 'anulada' : ''}" data-acc="verVenta" data-id="${esc(v.id)}"><td class="mono">${nroTicket(v)}</td><td class="mono">${hora(v.fecha)}</td>
        <td>${esc(v.items.slice(0, 3).map(i => (i.importe != null ? plata(i.importe) + ' de' : cant(i.cant)) + ' ' + i.nombre).join(', '))}${v.items.length > 3 ? ` y ${v.items.length - 3} más` : ''}</td>
        <td>${v.anulada ? '<span class="chip peligro">anulada</span>' : `<span class="chip ${v.medio === 'transferencia' ? 'info' : v.medio === 'mixto' ? 'alerta' : 'ok'}">${v.medio}</span>`}</td><td class="num">${plata(v.total)}</td></tr>`).join('') || '<tr><td colspan="5" class="vacio">No hay ventas ese día</td></tr>'}</tbody>
    </table></div>`;
};
CAMBIOS.diaVentas = el => { diaVentas = el.value || null; render(); };
ACC.verVenta = el => {
  const v = S.ventas[POS.ventas.get(el.dataset.id)];
  const caja = v.cajaId ? S.cajas[POS.cajas.get(v.cajaId)] : null;
  const puedeAnular = !v.anulada && caja && !caja.cerrada;
  abrirModal(`<h2>Ticket <span class="mono">${nroTicket(v)}</span> ${v.anulada ? '<span class="chip peligro">anulada</span>' : ''}</h2><p class="suave">${fechaHora(v.fecha)}${v.usuario ? ' · ' + esc(v.usuario) : ''}</p>
    <div class="tabla-caja"><table><thead><tr><th>Producto</th><th class="num">Cant.</th><th class="num">Precio</th><th class="num">Subtotal</th></tr></thead>
    <tbody>${v.items.map(i => `<tr><td>${esc(i.nombre)}</td><td class="num">${cant(i.cant)} ${i.unidad === 'kg' ? 'kg' : ''}</td><td class="num">${plata(i.precio)}</td><td class="num">${plata(sub(i))}</td></tr>`).join('')}</tbody>
    <tfoot><tr><td colspan="3">Total</td><td class="num">${plata(v.total)}</td></tr></tfoot></table></div>
    <p>Efectivo <b class="mono">${plata(v.efectivo)}</b> · Transferencia <b class="mono">${plata(v.transferencia)}</b>${v.vuelto ? ` · Vuelto <b class="mono">${plata(v.vuelto)}</b>` : ''}</p>
    ${!v.anulada && !puedeAnular ? '<p class="suave">No se puede anular: la caja de esa venta ya está cerrada.</p>' : ''}
    <div class="acciones">${puedeAnular ? '<button class="btn peligro" id="anular">Anular venta</button><span class="espacio"></span>' : ''}<button class="btn" id="reimp">Imprimir ticket</button><button class="btn primario" data-acc="cerrarModal" autofocus>Cerrar</button></div>`,
    m => { const b = $('#anular', m); if (b) b.onclick = () => anularVenta(v); $('#reimp', m).onclick = () => imprimirTicket(v); });
};
async function anularVenta(v) {
  cerrarModal();
  if (!await confirmar('Anular venta ' + nroTicket(v), 'Los productos vuelven al stock y la venta deja de contar en la caja.', 'Anular')) return;
  const nv = { ...v, anulada: true, fechaAnulacion: new Date().toISOString(), anuladaPor: EMAIL };
  const cambios = [['ventas', nv]];
  for (const it of v.items) if (it.productoId) cambios.push(['movimientos', mov(it.productoId, 'anulacion', it.cant, 'Anulación ' + nroTicket(v), { ventaId: v.id })]);
  await guardar(cambios);
  aviso('Venta anulada'); render();
}

// =====================================================================
// AJUSTES
// =====================================================================
let USUARIOS = null;
VISTAS.ajustes = () => `<h1>Ajustes</h1><p class="sub">${PRUEBA ? 'Modo prueba: los datos quedan solo en esta computadora.' : `Entraste como <b>${esc(EMAIL)}</b> (${esDueno() ? 'dueño' : 'cajero'}).`}</p>
  <div class="grilla ajustes">
    <div class="card"><h2>Este equipo</h2>
      <form data-form="equipo" class="campos">
        <label class="campo"><span>Puesto de caja</span><input name="puesto" type="number" min="1" max="99" step="1" value="${DISP.puesto}"></label>
        <label class="campo"><span>Papel del ticket</span><select name="ancho"><option value="80" ${DISP.ancho === 80 ? 'selected' : ''}>80 mm</option><option value="58" ${DISP.ancho === 58 ? 'selected' : ''}>58 mm</option></select></label>
        <label class="campo"><span>Ticket al cobrar</span><select name="ticket">${[['siempre', 'Imprimir siempre'], ['preguntar', 'Preguntar'], ['nunca', 'No imprimir']].map(([v, t]) => `<option value="${v}" ${DISP.ticket === v ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
        <div class="acciones ancho"><button type="button" class="btn" data-acc="ticketPrueba">Imprimir ticket de prueba</button><button class="btn primario">Guardar</button></div>
      </form>
      <p class="suave chico">Si cobran en más de una compu, poné un número de puesto distinto en cada una: cada puesto tiene su caja y su numeración de tickets.<br>
      Para que el ticket salga <b>sin la ventana de imprimir</b>: dejá la impresora térmica como predeterminada y abrí MAS Negocios con un acceso directo de Chrome que tenga <span class="mono">--kiosk-printing</span> al final del destino.</p></div>
    ${esDueno() ? `<div class="card"><h2>Negocio y ticket</h2>
      <form data-form="negocio" class="grilla">
        <label class="campo"><span>Nombre del negocio</span><input name="negocio" value="${esc(S.config.negocio)}"></label>
        <label class="campo"><span>Debajo del nombre en el ticket</span><textarea name="ticketEncabezado" rows="3" placeholder="Dirección, teléfono, CUIT…">${esc(S.config.ticketEncabezado)}</textarea></label>
        <label class="campo"><span>Mensaje al pie del ticket</span><input name="ticketPie" value="${esc(S.config.ticketPie)}"></label>
        <div class="acciones"><button class="btn primario">Guardar</button></div>
      </form></div>` : ''}
    ${esDueno() && !PRUEBA ? `<div class="card"><h2>Usuarios</h2>
      <p class="suave">Las personas que cobran entran con su propia cuenta de Google. Ven Vender, Ingreso, Caja y Ventas (sin costos ni ganancias).</p>
      <div id="usuarios">${pintarUsuarios()}</div>
      <form data-form="agregarUsuario" class="fila" style="margin-top:10px"><input name="nombre" placeholder="Nombre" style="flex:1;min-width:140px"><input name="email" type="email" placeholder="Mail de Google" required style="flex:2;min-width:200px"><button class="btn primario">Agregar</button></form></div>` : ''}
    ${esDueno() ? `<div class="card"><h2>Respaldo</h2>
      <p class="suave">${PRUEBA ? 'Bajá un respaldo para no perder lo cargado.' : 'Todo se guarda solo en la nube. Igual podés bajarte una copia en un archivo cuando quieras.'}</p>
      <div class="fila"><button class="btn primario" data-acc="respaldo">Descargar respaldo</button>${PRUEBA ? '<button class="btn" data-acc="restaurar">Restaurar un respaldo</button>' : ''}</div></div>` : ''}
    ${PRUEBA ? `<div class="card"><h2>Probar el sistema</h2>
      <p class="suave">Carga productos de kiosco y fiambrería y 30 días de ventas inventadas. Solo si no hay productos.</p>
      <div class="fila"><button class="btn" data-acc="demo" ${S.productos.length ? 'disabled' : ''}>Cargar datos de prueba</button><button class="btn peligro" data-acc="borrarTodo">Borrar todo</button></div></div>` : `<div class="card"><h2>Cuenta</h2>
      <p>${esc(LIC.nombre || '')}${LIC.vence ? ` · abono al día hasta el <b>${fechaCorta(LIC.vence)}</b>` : ''}</p>
      ${CONTACTO}
      <div class="fila"><button class="btn" data-acc="salir">Cerrar sesión</button></div>
      <p class="suave chico">Versión ${VERSION} · <a href="terminos.html" target="_blank" rel="noopener">Términos y privacidad</a></p></div>`}
  </div>`;
DESPUES.ajustes = () => { if (esDueno() && !PRUEBA && USUARIOS === null) cargarUsuarios(); };
function pintarUsuarios() {
  if (USUARIOS === null) return '<p class="suave">Cargando…</p>';
  if (USUARIOS === 'error') return '<p class="suave">No se pudo cargar (¿sin internet?).</p>';
  const cupo = LIC.max_usuarios || 1;
  return `<table><tbody>${USUARIOS.map(u => `<tr><td><b>${esc(u.nombre || '—')}</b><div class="suave chico">${esc(u.email)}</div></td><td class="suave chico">${u.ultimo_uso ? 'último ingreso ' + fechaHora(u.ultimo_uso) : 'todavía no entró'}</td><td class="num"><button class="btn chico peligro" data-acc="quitarUsuario" data-email="${esc(u.email)}">Quitar</button></td></tr>`).join('') || '<tr><td class="suave">Todavía no agregaste a nadie.</td></tr>'}</tbody></table>
    <p class="suave chico">Tu plan incluye ${cupo} usuario${cupo === 1 ? '' : 's'} además de vos (${USUARIOS.length} en uso).</p>`;
}
async function cargarUsuarios() {
  const { data, error } = await sb.rpc('neg_usuarios_lista');
  USUARIOS = error ? 'error' : data;
  const u = $('#usuarios'); if (u) u.innerHTML = pintarUsuarios();
}
FORMS.agregarUsuario = async f => {
  const { data, error } = await sb.rpc('neg_usuario_agregar', { p_email: f.email.value.trim(), p_nombre: f.nombre.value.trim() });
  if (error || !data.ok) return aviso(error ? 'Sin conexión' : data.error, true);
  aviso('Listo: ya puede entrar con ese mail'); f.reset(); USUARIOS = null; cargarUsuarios();
};
ACC.quitarUsuario = async el => {
  const email = el.dataset.email;
  if (!await confirmar('Quitar usuario', `${esc(email)} ya no va a poder entrar.`, 'Quitar')) return;
  const { error } = await sb.rpc('neg_usuario_quitar', { p_email: email });
  if (error) return aviso('Sin conexión', true);
  USUARIOS = null; render();
};
FORMS.equipo = f => {
  DISP.puesto = Math.min(99, Math.max(1, Math.round(numero(f.puesto.value)) || 1));
  DISP.ancho = +f.ancho.value === 58 ? 58 : 80;
  DISP.ticket = f.ticket.value;
  guardarDisp(); aviso('Guardado'); render();
};
ACC.ticketPrueba = () => imprimirTicket({ puesto: DISP.puesto, numero: 0, fecha: new Date().toISOString(), items: [{ nombre: 'Producto de ejemplo', cant: 2, precio: 1500 }, { nombre: 'Salame milán', cant: 0.24, precio: 12500, importe: 3000, unidad: 'kg' }], total: 6000, efectivo: 6000, transferencia: 0, recibido: 10000, vuelto: 4000, medio: 'efectivo' }, true);
FORMS.negocio = async f => { await guardarConfig({ negocio: f.negocio.value.trim() || 'Mi negocio', ticketEncabezado: f.ticketEncabezado.value.trim(), ticketPie: f.ticketPie.value.trim() }); aviso('Guardado'); render(); };
ACC.respaldo = () => {
  const datos = { app: 'mas-negocios', version: 2, fecha: new Date().toISOString(), productos: S.productos, ventas: S.ventas, movimientos: S.movimientos, cajas: S.cajas, config: S.config };
  descargar(`respaldo-mas-negocios-${hoy()}.json`, JSON.stringify(datos), 'application/json');
};
ACC.restaurar = () => abrirModal(`<h2>Restaurar respaldo</h2><p class="nota">Reemplaza TODO lo que hay ahora por lo del archivo.</p>
  <input type="file" id="arch-resp" accept=".json"><div class="acciones"><button class="btn fantasma" data-acc="cerrarModal">Cancelar</button></div>`, m => {
  $('#arch-resp', m).onchange = async e => {
    try {
      const d = JSON.parse(await e.target.files[0].text());
      if (d.app !== 'mas-negocios' || d.version !== 2) throw new Error('Ese archivo no es un respaldo de esta versión de MAS Negocios');
      await reemplazarTodo(d);
      cerrarModal(); aviso('Respaldo restaurado'); render();
    } catch (err) { aviso(err.message, true); }
  };
});
async function reemplazarTodo(d) {
  await DB.tx([...TABLAS, 'pendientes', 'meta'], tx => {
    for (const s of [...TABLAS, 'pendientes', 'meta']) tx.objectStore(s).clear();
    for (const s of ['productos', 'ventas', 'movimientos', 'cajas']) for (const o of d[s] || []) tx.objectStore(s).put(o);
    if (d.config) tx.objectStore('config').put(Object.assign({}, CONFIG_BASE, d.config, { id: 'general' }));
  });
  await cargarTodo();
  carrito = []; ingreso.lineas = []; ultimaVenta = null;
}
ACC.borrarTodo = async () => {
  if (!await confirmar('Borrar todo', 'Se borran productos, ventas, cajas y movimientos de esta computadora. <b>No se puede deshacer.</b>', 'Borrar todo')) return;
  await reemplazarTodo({}); aviso('Datos borrados'); render();
};
ACC.salir = async () => {
  if (PEND.size && !await confirmar('Hay datos sin subir', `Quedan <b>${PEND.size}</b> cambios sin subir a la nube (falta internet). Se suben la próxima vez que entres en esta compu.`, 'Cerrar sesión igual')) return;
  await sb.auth.signOut().catch(() => {});
  try { google.accounts.id.disableAutoSelect(); } catch { /* sin google */ }
  location.hash = ''; location.reload();
};
ACC.demo = async () => {
  if (S.productos.length) return;
  const base = [
    ['7790895000997', 'Coca-Cola 500 ml', 'Bebidas', 'Distribuidora Norte', 620, 1100, 24, 12],
    ['7790895001000', 'Coca-Cola 1,5 L', 'Bebidas', 'Distribuidora Norte', 1150, 2000, 12, 6],
    ['7798062540014', 'Agua mineral 500 ml', 'Bebidas', 'Distribuidora Norte', 380, 750, 30, 12],
    ['7790310981540', 'Cerveza lata 473 ml', 'Bebidas', 'Distribuidora Norte', 900, 1600, 24, 24],
    ['7790580120302', 'Alfajor triple chocolate', 'Golosinas', 'Golosinas del Centro', 420, 800, 40, 24],
    ['7790580660204', 'Alfajor simple', 'Golosinas', 'Golosinas del Centro', 260, 500, 30, 24],
    ['7622300840017', 'Chicles menta x 10', 'Golosinas', 'Golosinas del Centro', 330, 600, 20, 20],
    ['7790040613707', 'Chocolate con leche 100 g', 'Golosinas', 'Golosinas del Centro', 1100, 1900, 10, 10],
    ['7790310000531', 'Papas fritas 85 g', 'Snacks', 'Snacks SRL', 950, 1700, 15, 12],
    ['7790310000548', 'Maní salado 120 g', 'Snacks', 'Snacks SRL', 600, 1100, 8, 12],
    ['7790070012300', 'Galletitas de agua 150 g', 'Almacén', 'Almacén Mayorista', 480, 850, 18, 20],
    ['7791234000024', 'Encendedor', 'Varios', 'Almacén Mayorista', 350, 700, 15, 50],
    ['2000001', 'Salame milán', 'Fiambrería', 'Fiambres del Sur', 7800, 12500, 6, 1, 'kg'],
    ['2000002', 'Queso de máquina', 'Fiambrería', 'Fiambres del Sur', 6200, 9800, 8, 1, 'kg'],
    ['2000003', 'Jamón cocido', 'Fiambrería', 'Fiambres del Sur', 7000, 11500, 5, 1, 'kg'],
  ];
  const ahora = new Date().toISOString();
  const cambios = [], prods = [];
  let nInt = 0;
  for (const [codigo, nombre, rubro, proveedor, costo, precio, stock, bulto, unidad] of base) {
    const p = { id: uid(), codigo, interno: String(++nInt), nombre, rubro, proveedor, costo, precio, minimo: unidad === 'kg' ? 2 : Math.ceil(stock / 4), bulto, unidad: unidad || 'u', porPrecio: unidad === 'kg', activo: true, creado: ahora };
    prods.push(p); cambios.push(['productos', p]);
    cambios.push(['movimientos', Object.assign(mov(p.id, 'inicial', stock * 3, 'Stock inicial (prueba)'), { fecha: new Date(Date.now() - 31 * 864e5).toISOString() })]);
  }
  const peso = [9, 3, 6, 4, 8, 5, 3, 2, 4, 2, 3, 2, 3, 3, 2];
  let n = 0;
  for (let d = 30; d >= 1; d--) {
    const dia = new Date(); dia.setDate(dia.getDate() - d);
    if (dia.getDay() === 0) continue;
    const cuantas = 12 + Math.floor(Math.random() * 14);
    for (let k = 0; k < cuantas; k++) {
      dia.setHours(8 + Math.floor(Math.random() * 13), Math.floor(Math.random() * 60), 0, 0);
      const items = [];
      for (let j = 0, lineas = 1 + Math.floor(Math.random() * 3); j < lineas; j++) {
        let x = Math.random() * peso.reduce((a, b) => a + b, 0), i = 0;
        while ((x -= peso[i]) > 0) i++;
        const p = prods[i];
        if (items.some(it => it.productoId === p.id)) continue;
        if (p.porPrecio) { const imp = [2000, 2500, 3000, 4000, 5000][Math.floor(Math.random() * 5)]; items.push({ productoId: p.id, codigo: p.codigo, nombre: p.nombre, cant: r3(imp / p.precio), precio: p.precio, costo: p.costo, importe: imp, unidad: 'kg' }); }
        else items.push({ productoId: p.id, codigo: p.codigo, nombre: p.nombre, cant: 1 + (Math.random() < 0.2 ? 1 : 0), precio: p.precio, costo: p.costo, unidad: 'u' });
      }
      const total = r2(items.reduce((a, it) => a + sub(it), 0));
      const tr = Math.random() < 0.35;
      const v = { id: uid(), puesto: DISP.puesto, numero: ++n, fecha: dia.toISOString(), dia: diaLocal(dia), items, total, efectivo: tr ? 0 : total, transferencia: tr ? total : 0, recibido: tr ? 0 : total, vuelto: 0, medio: tr ? 'transferencia' : 'efectivo', cajaId: null, anulada: false, demo: true };
      cambios.push(['ventas', v]);
      for (const it of items) cambios.push(['movimientos', Object.assign(mov(it.productoId, 'venta', -it.cant, 'Venta ' + nroTicket(v)), { fecha: v.fecha })]);
    }
  }
  await guardar(cambios);
  aviso(`Cargados ${prods.length} productos y ${n} ventas de prueba`); render();
};

// ---------- archivos e impresión ----------
function aCSV(filas) { return '﻿' + filas.map(f => f.map(v => { const s = typeof v === 'number' ? String(v).replace('.', ',') : String(v ?? ''); return /[;"\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }).join(';')).join('\r\n'); }
function descargar(nombre, contenido, tipo) {
  const url = URL.createObjectURL(new Blob([contenido], { type: tipo }));
  const a = document.createElement('a'); a.href = url; a.download = nombre; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
async function copiar(txt) {
  try { await navigator.clipboard.writeText(txt); }
  catch { const t = document.createElement('textarea'); t.value = txt; document.body.appendChild(t); t.select(); document.execCommand('copy'); t.remove(); }
}
function imprimir(html) { $('#imprimir').innerHTML = html; window.print(); }

// =====================================================================
// ENTRAR (Google + licencia)
// =====================================================================
function pantalla(titulo, texto, botones = '') {
  $('#app').hidden = true; $('#entrada').hidden = false;
  $('#entrada-caja').innerHTML = `<div class="marca-grande"><span class="marca-m">M</span><span>MAS Negocios</span></div>
    <h1>${titulo}</h1><p class="sub">${texto}</p><div class="err" id="lerr"></div>${botones}`;
}
const boton = (txt, acc, sec) => `<button type="button" class="btn ${sec ? 'fantasma' : 'primario'} grande" data-acc="${acc}">${txt}</button>`;
function cargarGoogle() {
  return new Promise((ok, mal) => {
    if (window.google && google.accounts && google.accounts.id) return ok();
    const s = document.createElement('script'); s.src = 'https://accounts.google.com/gsi/client'; s.async = true;
    s.onload = () => ok(); s.onerror = () => mal(new Error('No se pudo cargar Google (¿sin internet?)'));
    document.head.appendChild(s);
  });
}
async function mostrarLogin(msg) {
  pantalla('Entrá con Google', 'Usá la cuenta de Google que tiene la licencia de tu negocio (o la que te dio el dueño, si cobrás en el negocio).',
    `<div id="gbtn" class="gbtn"></div><p class="chico centro">Ver los <a href="terminos.html" target="_blank" rel="noopener">términos de uso y privacidad</a>.</p>`);
  if (msg) $('#lerr').textContent = msg;
  try {
    await cargarGoogle();
    google.accounts.id.initialize({ client_id: GOOGLE_CLIENT_ID, callback: conCredencial, auto_select: false, ux_mode: 'popup' });
    google.accounts.id.renderButton($('#gbtn'), { theme: 'filled_black', size: 'large', shape: 'rectangular', text: 'continue_with', locale: 'es', width: 300 });
  } catch (e) { $('#lerr').textContent = e.message; $('#gbtn').innerHTML = boton('Probar de nuevo', 'reintentar'); }
}
async function conCredencial(r) {
  $('#lerr').textContent = 'Entrando…';
  const { data, error } = await sb.auth.signInWithIdToken({ provider: 'google', token: r.credential });
  if (error) { $('#lerr').textContent = 'No se pudo entrar: ' + error.message; return; }
  EMAIL = (data.user && data.user.email || '').toLowerCase();
  despuesDeEntrar();
}
function emailGuardado() {
  try { const k = Object.keys(localStorage).find(x => /^sb-.*-auth-token$/.test(x)); return k ? (JSON.parse(localStorage.getItem(k)).user.email || '').toLowerCase() : ''; } catch { return ''; }
}
async function despuesDeEntrar() {
  let data, error;
  try { ({ data, error } = await sb.rpc('neg_entrar')); } catch (e) { error = e; }
  if (error) {
    const red = !navigator.onLine || /fetch|network|load failed|timeout/i.test(String(error.message || error));
    if (!red && !DEV) return mostrarLogin('Volvé a entrar con tu cuenta de Google.');
    // sin internet: si la licencia se verificó hace poco en esta compu, se deja trabajar
    const g = lsGet('mas-negocios-lic', null);
    if (g && g.email === EMAIL && Date.now() - g.cuando < DIAS_SIN_INTERNET * 864e5 && g.lic.vence >= hoy()) { LIC = g.lic; SIN_CONEXION_AL_ENTRAR = true; return abrirApp(); }
    return pantalla('No se pudo verificar la licencia', 'Revisá la conexión a internet.', boton('Probar de nuevo', 'reintentar') + boton('Usar otra cuenta de Google', 'cambiarCuenta', true));
  }
  LIC = data || {};
  const quien = `<b>${esc(EMAIL)}</b>`;
  if (LIC.estado === 'sin-sesion') { await sb.auth.signOut(); return mostrarLogin(); }
  if (LIC.estado === 'sin-licencia') return pantalla('Sin licencia', `La cuenta ${quien} no tiene una licencia de MAS Negocios.`, CONTACTO + boton('Probar de nuevo', 'reintentar') + boton('Usar otra cuenta de Google', 'cambiarCuenta', true));
  if (LIC.estado === 'suspendida') return pantalla('Licencia suspendida', '<b>Tus datos no se borran</b>: quedan guardados.', CONTACTO + boton('Probar de nuevo', 'reintentar') + boton('Usar otra cuenta de Google', 'cambiarCuenta', true));
  if (LIC.estado === 'vencida') return pantalla('El abono venció', `Venció el ${fechaCorta(LIC.vence)}. <b>Tus datos no se borran</b>: quedan guardados.`, CONTACTO + boton('Probar de nuevo', 'reintentar') + boton('Usar otra cuenta de Google', 'cambiarCuenta', true));
  if (LIC.rol === 'dueno' && LIC.terminos !== TERMINOS_V) return mostrarTerminos();
  lsSet('mas-negocios-lic', { email: EMAIL, cuando: Date.now(), lic: LIC });
  abrirApp();
}
function mostrarTerminos() {
  pantalla('Términos de uso', 'Antes de seguir, leé y aceptá los términos de uso y privacidad de MAS Negocios.',
    `<ul class="lista-terminos">
      <li>Los datos de tu negocio son tuyos. Los guardamos para que el sistema funcione y no se los damos a nadie.</li>
      <li>El ticket que imprime el sistema <b>no es factura</b>.</li>
      <li>El abono es mensual. Si vence, el sistema se bloquea, pero tus datos no se borran.</li></ul>
    <p class="centro"><a href="terminos.html" target="_blank" rel="noopener">Leer los términos completos</a></p>` + boton('Acepto', 'aceptarTerminos') + boton('No acepto', 'noAcepto', true));
}
ACC.aceptarTerminos = async () => {
  $('#lerr').textContent = 'Guardando…';
  const { data, error } = await sb.rpc('neg_aceptar_terminos', { p_version: TERMINOS_V });
  if (error || !data || !data.ok) { $('#lerr').textContent = 'No se pudo guardar. Revisá la conexión y probá de nuevo.'; return; }
  LIC.terminos = TERMINOS_V; despuesDeEntrar();
};
ACC.noAcepto = () => pantalla('No aceptaste los términos', 'Para usar MAS Negocios hay que aceptarlos. <b>Tus datos no se borran.</b>', CONTACTO + boton('Volver a leerlos', 'verTerminos') + boton('Salir', 'cambiarCuenta', true));
ACC.verTerminos = () => mostrarTerminos();
ACC.reintentar = () => (EMAIL ? despuesDeEntrar() : mostrarLogin());
ACC.cambiarCuenta = async () => { await sb.auth.signOut().catch(() => {}); try { google.accounts.id.disableAutoSelect(); } catch { /* */ } EMAIL = ''; mostrarLogin(); };
ACC.recargar = () => location.reload();

let appAbierta = false;
async function abrirApp() {
  pantalla('Abriendo tu negocio…', 'Un momento.');
  await DB.abrir(PRUEBA ? 'mas-negocios-prueba' : 'mas-negocios-' + LIC.negocio);
  await cargarTodo();
  $('#usuario-chip').textContent = PRUEBA ? 'prueba' : (LIC.usuario || EMAIL.split('@')[0]) + (esDueno() ? '' : ' · cajero');
  appAbierta = true;
  if (!PRUEBA && !S.productos.length && !S.ventas.length && !SIN_CONEXION_AL_ENTRAR) {
    pantalla('Trayendo tus datos…', 'La primera vez en esta compu puede tardar un poco.');
    await Sync.ciclo();
  }
  $('#entrada').hidden = true; $('#app').hidden = false;
  render();
  if (!PRUEBA) {
    Sync.ciclo();
    setInterval(() => Sync.ciclo(), 15000);
    if (SIN_CONEXION_AL_ENTRAR) aviso('Sin internet: podés seguir vendiendo, se guarda en la nube cuando vuelva', true);
  }
}

// ---------- eventos ----------
ACC.cerrarModal = () => cerrarModal();
document.addEventListener('click', e => {
  const el = e.target.closest('[data-acc]');
  if (el && !el.disabled && ACC[el.dataset.acc]) { e.preventDefault(); ACC[el.dataset.acc](el, e); }
});
document.addEventListener('submit', e => {
  const f = e.target.closest('[data-form]');
  if (f && FORMS[f.dataset.form]) { e.preventDefault(); FORMS[f.dataset.form](f, e); }
});
document.addEventListener('change', e => { const el = e.target.closest('[data-cambio]'); if (el && CAMBIOS[el.dataset.cambio] && el.dataset.cambio !== 'filtroProd') CAMBIOS[el.dataset.cambio](el, e); });
document.addEventListener('input', e => { const el = e.target.closest('[data-cambio="filtroProd"]'); if (el) CAMBIOS.filtroProd(el); });
$('#modal').addEventListener('mousedown', e => { if (e.target.id === 'modal') cerrarModal(); });
document.addEventListener('keydown', e => {
  if (!appAbierta) return;
  if (e.key === 'Escape' && !$('#modal').hidden) { e.preventDefault(); cerrarModal(); return; }
  if (!$('#modal').hidden) return;
  if (e.key === 'F2' && ruta === 'vender') { e.preventDefault(); ACC.cobrar(); return; }
  // si el lector dispara con el foco fuera de un campo, lo leído va al buscador
  const enCampo = /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement?.tagName);
  if (!enCampo && e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey && $('#scan')) $('#scan').focus();
});
window.addEventListener('hashchange', () => { if (appAbierta) { resultadosVenta = []; render(); } });
window.addEventListener('online', () => Sync.ciclo());
window.addEventListener('offline', () => { Sync.estado = 'sin-conexion'; pintarEstado(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) Sync.ciclo(); });

// ---------- arranque ----------
(async () => {
  try {
    if ('serviceWorker' in navigator && !LOCAL) navigator.serviceWorker.register('sw.js').catch(() => {});
    if (PRUEBA) { LIC = { rol: params.get('rol') === 'cajero' ? 'cajero' : 'dueno', nombre: 'Prueba' }; EMAIL = 'prueba@local'; return await abrirApp(); }
    if (!window.supabase) throw new Error('No se pudo cargar el sistema. Revisá la conexión a internet y recargá la página.');
    if (DEV) {
      EMAIL = (params.get('email') || 'dueno@prueba.com').toLowerCase();
      sb = supabase.createClient(location.origin, 'dev', { auth: { persistSession: false, autoRefreshToken: false }, global: { headers: { 'x-prueba-email': EMAIL } } });
      return await despuesDeEntrar();
    }
    sb = supabase.createClient(SB_URL, SB_KEY);
    let ses = null;
    try { ses = (await sb.auth.getSession()).data.session; } catch { /* sin internet */ }
    EMAIL = ((ses && ses.user && ses.user.email) || emailGuardado() || '').toLowerCase();
    if (!ses && !EMAIL) return mostrarLogin();
    await despuesDeEntrar();
  } catch (err) {
    console.error(err);
    pantalla('No se pudo abrir', esc(err.message), boton('Recargar', 'recargar'));
  }
})();
