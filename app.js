'use strict';
/* MAS Negocios — punto de venta simple con lector de códigos, stock, sugerido de compra y cierre de caja.
   Todo se guarda en este navegador (IndexedDB). Respaldo desde Ajustes. */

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
const fechaCorta = dia => { const [a, m, d] = dia.split('-'); return `${d}/${m}/${a}`; };
const normal = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
function numero(v) {
  if (typeof v === 'number') return v;
  let s = String(v ?? '').trim().replace(/\$/g, '').replace(/\s/g, '');
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  const n = parseFloat(s);
  return isNaN(n) ? 0 : n;
}

const ACC = {}, FORMS = {}, CAMBIOS = {};

// ---------- base de datos ----------
const DB = {
  db: null,
  abrir() {
    return new Promise((ok, mal) => {
      const req = indexedDB.open('mas-negocios', 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        for (const s of ['productos', 'ventas', 'movimientos', 'cajas'])
          if (!db.objectStoreNames.contains(s)) db.createObjectStore(s, { keyPath: 'id', autoIncrement: true });
        if (!db.objectStoreNames.contains('config')) db.createObjectStore('config', { keyPath: 'k' });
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
  // ops: [[store, objeto]] para guardar, [[store, id, 'borrar']] para borrar, [[store, null, 'vaciar']]
  guardar(ops) {
    const stores = [...new Set(ops.map(o => o[0]))];
    return new Promise((ok, mal) => {
      const tx = this.db.transaction(stores, 'readwrite');
      for (const [s, obj, acc] of ops) {
        const st = tx.objectStore(s);
        if (acc === 'borrar') st.delete(obj);
        else if (acc === 'vaciar') st.clear();
        else {
          if (obj.id === undefined && s !== 'config') delete obj.id;
          const r = st.put(obj);
          r.onsuccess = () => { if (s !== 'config') obj.id = r.result; };
        }
      }
      tx.oncomplete = () => ok();
      tx.onerror = () => mal(tx.error);
      tx.onabort = () => mal(tx.error || new Error('Operación cancelada'));
    });
  },
};

const S = { productos: [], ventas: [], movimientos: [], cajas: [], config: null };
const CONFIG_BASE = { k: 'general', negocio: 'Mi negocio', ultimoNumero: 0, diasHistoria: 30, diasCobertura: 7, ultimoRespaldo: null };

async function cargarTodo() {
  for (const s of ['productos', 'ventas', 'movimientos', 'cajas']) S[s] = await DB.todos(s);
  const conf = await DB.todos('config');
  S.config = Object.assign({}, CONFIG_BASE, conf.find(c => c.k === 'general') || {});
}

const prodPorId = id => S.productos.find(p => p.id === id);
const prodPorCodigo = c => { c = String(c || '').trim(); return c ? S.productos.find(p => p.activo !== false && p.codigo === c) : null; };
const activos = () => S.productos.filter(p => p.activo !== false);
const cajaAbierta = () => S.cajas.find(c => !c.cerrada) || null;
const lista = campo => [...new Set(activos().map(p => (p[campo] || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));

function buscarProductos(texto, max = 8) {
  const t = normal(texto).split(/\s+/).filter(Boolean);
  if (!t.length) return [];
  return activos().filter(p => { const h = normal(p.nombre + ' ' + p.codigo + ' ' + (p.proveedor || '') + ' ' + (p.rubro || '')); return t.every(x => h.includes(x)); }).slice(0, max);
}

// ---------- avisos y modal ----------
let avisoT;
function aviso(txt, error = false) {
  const a = $('#aviso');
  a.textContent = txt; a.className = 'aviso' + (error ? ' error' : ''); a.hidden = false;
  clearTimeout(avisoT); avisoT = setTimeout(() => { a.hidden = true; }, error ? 4000 : 2200);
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
  if (cb) cb(); else enfocarEscaner();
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

// ---------- ruteo ----------
const VISTAS = {};
let ruta = 'vender';
function render() {
  ruta = (location.hash || '#vender').slice(1).split('?')[0];
  if (!VISTAS[ruta]) ruta = 'vender';
  document.querySelectorAll('#menu a').forEach(a => a.classList.toggle('activo', a.dataset.ruta === ruta));
  const c = cajaAbierta();
  const chip = $('#chip-caja');
  chip.className = 'chip-caja ' + (c ? 'abierta' : 'cerrada');
  chip.textContent = c ? 'CAJA ABIERTA · ' + hora(c.abierta) : 'CAJA CERRADA';
  $('#vista').innerHTML = VISTAS[ruta]();
  if (DESPUES[ruta]) DESPUES[ruta]();
}
const DESPUES = {};
function enfocarEscaner() { if (!$('#modal').hidden) return; const s = $('#scan'); if (s) s.focus(); }

// =====================================================================
// VENDER
// =====================================================================
let carrito = []; // {productoId, codigo, nombre, cant, precio, costo}
let resultadosVenta = [];
let ultimaVenta = null;

const totalCarrito = () => r2(carrito.reduce((a, l) => a + l.cant * l.precio, 0));

VISTAS.vender = () => {
  const total = totalCarrito();
  const filas = carrito.map((l, i) => {
    const p = l.productoId ? prodPorId(l.productoId) : null;
    const stockChip = p ? (p.stock - l.cant < 0 ? `<span class="chip peligro">stock ${cant(p.stock)}</span>` : '') : '<span class="chip neutro">sin código</span>';
    return `<tr>
      <td><b>${esc(l.nombre)}</b><div class="suave mono" style="font-size:12px">${esc(l.codigo || '')}</div></td>
      <td>${stockChip}</td>
      <td class="num"><input class="cant-in" type="number" step="any" min="0" value="${l.cant}" data-cambio="cantLinea" data-i="${i}"></td>
      <td class="num">${plata(l.precio)}</td>
      <td class="num"><b>${plata(l.cant * l.precio)}</b></td>
      <td><button class="btn chico fantasma" data-acc="quitarLinea" data-i="${i}" title="Quitar">✕</button></td>
    </tr>`;
  }).reverse().join('');
  const res = resultadosVenta.length ? `<div class="resultados">${resultadosVenta.map(p => `
      <button class="btn resultado" data-acc="agregarId" data-id="${p.id}"><span><b>${esc(p.nombre)}</b> <span class="suave mono">${esc(p.codigo)}</span></span><span class="mono">${plata(p.precio)} · stock ${cant(p.stock)}</span></button>`).join('')}</div>` : '';
  const c = cajaAbierta();
  return `<section class="vender">
    <div>
      <form class="escaner" data-form="escanear">
        <input id="scan" autocomplete="off" placeholder="Pasá el lector o escribí código / nombre  (3*código = 3 unidades)">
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
      <div class="suave">${carrito.length} ${carrito.length === 1 ? 'línea' : 'líneas'} · ${cant(carrito.reduce((a, l) => a + l.cant, 0))} unidades</div>
      <button class="btn acento grande" data-acc="cobrar" ${carrito.length ? '' : 'disabled'}>Cobrar  (F2)</button>
      <button class="btn" data-acc="suelto">Artículo sin código</button>
      <button class="btn fantasma" data-acc="vaciar" ${carrito.length ? '' : 'disabled'}>Vaciar</button>
      ${c ? '' : '<div class="nota">La caja está cerrada. Al cobrar te pide abrirla.</div>'}
      ${ultimaVenta ? `<div class="ultima">Última venta N° <b class="mono">${ultimaVenta.numero}</b> · ${plata(ultimaVenta.total)}${ultimaVenta.vuelto > 0 ? ` · vuelto <b class="mono">${plata(ultimaVenta.vuelto)}</b>` : ''}</div>` : ''}
    </aside>
  </section>`;
};
DESPUES.vender = enfocarEscaner;

function agregarAlCarrito(p, n = 1) {
  const l = carrito.find(x => x.productoId === p.id);
  if (l) { l.cant = r3(l.cant + n); carrito.push(carrito.splice(carrito.indexOf(l), 1)[0]); }
  else carrito.push({ productoId: p.id, codigo: p.codigo, nombre: p.nombre, cant: n, precio: p.precio, costo: p.costo || 0 });
  resultadosVenta = [];
  render();
}

function leerCantidadYTexto(txt) {
  const m = txt.match(/^(\d+(?:[.,]\d+)?)\s*[*x]\s*(.+)$/i);
  return m ? { n: numero(m[1]), t: m[2].trim() } : { n: 1, t: txt.trim() };
}

FORMS.escanear = () => {
  const inp = $('#scan');
  const { n, t } = leerCantidadYTexto(inp.value);
  inp.value = '';
  if (!t) return;
  const p = prodPorCodigo(t);
  if (p) return agregarAlCarrito(p, n);
  const encontrados = buscarProductos(t);
  if (encontrados.length === 1 && !/^\d{6,}$/.test(t)) return agregarAlCarrito(encontrados[0], n);
  if (encontrados.length) { resultadosVenta = encontrados; render(); return; }
  if (/^\d{4,}$/.test(t)) {
    abrirModal(`<h2>Código no cargado</h2><p>El código <b class="mono">${esc(t)}</b> no está en tus productos.</p>
      <div class="acciones"><button class="btn fantasma" data-acc="cerrarModal">Cancelar</button><button class="btn primario" id="alta" autofocus>Darlo de alta ahora</button></div>`,
      m => { $('#alta', m).onclick = () => formProducto({ codigo: t }, p2 => { if (p2) agregarAlCarrito(p2, n); }); });
  } else aviso('No encontré "' + t + '"', true);
};

ACC.agregarId = el => { const p = prodPorId(+el.dataset.id); if (p) agregarAlCarrito(p); };
ACC.quitarLinea = el => { carrito.splice(+el.dataset.i, 1); render(); };
ACC.vaciar = async () => { if (await confirmar('Vaciar la venta', 'Se sacan todos los productos de esta venta.', 'Vaciar')) { carrito = []; render(); } };
CAMBIOS.cantLinea = el => {
  const l = carrito[+el.dataset.i]; const v = r3(numero(el.value));
  if (!l) return;
  if (v <= 0) carrito.splice(+el.dataset.i, 1); else l.cant = v;
  render();
};

ACC.suelto = () => {
  abrirModal(`<h2>Artículo sin código</h2>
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
      try { await registrarVenta(pago); cerrarModal(); aviso('Venta registrada' + (pago.vuelto > 0 ? ' · vuelto ' + plata(pago.vuelto) : '')); }
      catch (err) { console.error(err); aviso('No se pudo guardar la venta: ' + err.message, true); $('#confirmar-cobro', m).disabled = false; }
    };
  });
};

async function registrarVenta(pago) {
  const caja = cajaAbierta();
  const conf = Object.assign({}, S.config, { ultimoNumero: S.config.ultimoNumero + 1 });
  const items = carrito.map(l => ({ ...l }));
  const venta = { numero: conf.ultimoNumero, fecha: new Date().toISOString(), dia: hoy(), items, total: totalCarrito(), ...pago, cajaId: caja.id, anulada: false };
  const ops = [['ventas', venta], ['config', conf]];
  const prods = [], movs = [];
  for (const it of items) {
    if (!it.productoId) continue;
    const p = { ...prodPorId(it.productoId) };
    p.stock = r3((p.stock || 0) - it.cant);
    prods.push(p); ops.push(['productos', p]);
    const mv = { fecha: venta.fecha, productoId: p.id, tipo: 'venta', cant: -it.cant, nota: 'Venta N° ' + venta.numero };
    movs.push(mv); ops.push(['movimientos', mv]);
  }
  await DB.guardar(ops);
  S.config = conf; S.ventas.push(venta); S.movimientos.push(...movs);
  for (const p of prods) S.productos[S.productos.findIndex(x => x.id === p.id)] = p;
  ultimaVenta = venta; carrito = [];
  render();
}

// =====================================================================
// PRODUCTOS
// =====================================================================
let filtroProd = '';
VISTAS.productos = () => {
  const lista = filtroProd ? buscarProductos(filtroProd, 1e9) : activos().slice().sort((a, b) => a.nombre.localeCompare(b.nombre));
  const bajo = activos().filter(p => (p.stock || 0) <= (p.minimo || 0)).length;
  const valor = activos().reduce((a, p) => a + Math.max(0, p.stock || 0) * (p.costo || 0), 0);
  return `<div class="encabezado"><div><h1>Productos</h1><p class="sub">Pasá un producto por el lector para buscarlo o darlo de alta.</p></div>
    <div class="fila"><button class="btn" data-acc="importarCSV">Importar desde Excel (CSV)</button><button class="btn primario" data-acc="nuevoProducto">Nuevo producto</button></div></div>
    <div class="kpis">
      <div class="kpi"><div class="label">Productos</div><div class="valor">${activos().length}</div></div>
      <div class="kpi ${bajo ? 'alerta' : 'ok'}"><div class="label">En o bajo el mínimo</div><div class="valor">${bajo}</div></div>
      <div class="kpi"><div class="label">Stock valorizado a costo</div><div class="valor">${plata(valor)}</div></div>
    </div>
    <form data-form="buscarProd" class="escaner"><input id="scan" value="${esc(filtroProd)}" autocomplete="off" placeholder="Código o nombre…" data-cambio="filtroProd"><button class="btn">Buscar</button></form>
    <div class="tabla-caja"><table>
      <thead><tr><th>Código</th><th>Producto</th><th>Rubro</th><th>Proveedor</th><th class="num">Costo</th><th class="num">Precio</th><th class="num">Margen</th><th class="num">Stock</th><th class="num">Mín.</th></tr></thead>
      <tbody>${lista.map(p => {
        const margen = p.costo > 0 ? ((p.precio / p.costo - 1) * 100) : null;
        const st = p.stock || 0;
        const chip = st <= 0 ? 'peligro' : st <= (p.minimo || 0) ? 'alerta' : '';
        return `<tr class="clic" data-acc="editarProducto" data-id="${p.id}">
          <td class="mono">${esc(p.codigo)}</td><td><b>${esc(p.nombre)}</b></td><td>${esc(p.rubro || '')}</td><td>${esc(p.proveedor || '')}</td>
          <td class="num">${plata(p.costo)}</td><td class="num">${plata(p.precio)}</td><td class="num">${margen === null ? '—' : margen.toFixed(0) + ' %'}</td>
          <td class="num">${chip ? `<span class="chip ${chip}">${cant(st)}</span>` : cant(st)}</td><td class="num">${cant(p.minimo || 0)}</td></tr>`;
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
let filtroT;
CAMBIOS.filtroProd = el => { clearTimeout(filtroT); filtroT = setTimeout(() => { filtroProd = el.value.trim(); render(); }, 250); };
ACC.nuevoProducto = () => formProducto({});
ACC.editarProducto = el => formProducto(prodPorId(+el.dataset.id));

function formProducto(p, alGuardar) {
  const nuevo = !p.id;
  const margen = p.costo > 0 && p.precio ? ((p.precio / p.costo - 1) * 100).toFixed(1) : '';
  let guardado = null;
  abrirModal(`<h2>${nuevo ? 'Nuevo producto' : 'Editar producto'}</h2>
    <form id="form-prod" class="campos">
      <label class="campo"><span>Código de barras</span><input name="codigo" value="${esc(p.codigo || '')}" ${p.codigo ? '' : 'autofocus'} autocomplete="off" placeholder="Pasalo por el lector"></label>
      <label class="campo"><span>Nombre</span><input name="nombre" value="${esc(p.nombre || '')}" required ${p.codigo && nuevo ? 'autofocus' : ''}></label>
      <label class="campo"><span>Rubro</span><input name="rubro" list="dl-rubros" value="${esc(p.rubro || '')}"></label>
      <label class="campo"><span>Proveedor</span><input name="proveedor" list="dl-prov" value="${esc(p.proveedor || '')}"></label>
      <label class="campo"><span>Costo</span><input name="costo" type="number" step="0.01" min="0" value="${p.costo ?? ''}"></label>
      <label class="campo"><span>Margen %</span><input name="margen" type="number" step="0.1" value="${margen}"></label>
      <label class="campo"><span>Precio de venta</span><input name="precio" type="number" step="0.01" min="0" value="${p.precio ?? ''}" required></label>
      <label class="campo"><span>${nuevo ? 'Stock inicial' : 'Stock actual'}</span><input name="stock" type="number" step="any" value="${p.stock ?? 0}"></label>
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
    const baja = $('#baja', m);
    if (baja) baja.onclick = async () => {
      const q = { ...p, activo: false };
      await DB.guardar([['productos', q]]);
      S.productos[S.productos.findIndex(x => x.id === p.id)] = q;
      cerrarModal(); aviso('Producto dado de baja'); render();
    };
    f.onsubmit = async e => {
      e.preventDefault();
      const d = Object.fromEntries(new FormData(f));
      const codigo = d.codigo.trim();
      const otro = codigo && S.productos.find(x => x.activo !== false && x.codigo === codigo && x.id !== p.id);
      if (otro) return aviso('Ese código ya es de "' + otro.nombre + '"', true);
      const q = { ...p, codigo, nombre: d.nombre.trim(), rubro: d.rubro.trim(), proveedor: d.proveedor.trim(), costo: r2(numero(d.costo)), precio: r2(numero(d.precio)), stock: r3(numero(d.stock)), minimo: r3(numero(d.minimo)), bulto: Math.max(1, Math.round(numero(d.bulto)) || 1), activo: true };
      if (nuevo) q.creado = new Date().toISOString();
      const ops = [['productos', q]];
      const dif = r3(q.stock - (p.stock || 0));
      let mv = null;
      await DB.guardar(ops);
      if (dif !== 0) { mv = { fecha: new Date().toISOString(), productoId: q.id, tipo: nuevo ? 'inicial' : 'ajuste', cant: dif, nota: nuevo ? 'Stock inicial' : 'Ajuste manual' }; await DB.guardar([['movimientos', mv]]); S.movimientos.push(mv); }
      if (nuevo) S.productos.push(q); else S.productos[S.productos.findIndex(x => x.id === p.id)] = q;
      guardado = q;
      cerrarModal(); aviso(nuevo ? 'Producto creado' : 'Producto guardado');
    };
  }, () => { if (alGuardar) alGuardar(guardado); else render(); });
}

// ----- importar CSV -----
ACC.importarCSV = () => {
  abrirModal(`<h2>Importar productos</h2>
    <p>Desde Excel: <b>Guardar como → CSV</b>. La primera fila tiene que tener los títulos. Columnas que reconoce:</p>
    <p class="mono" style="font-size:12px">codigo · nombre · precio · costo · stock · minimo · proveedor · rubro · bulto</p>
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
  const alias = { codigo: ['codigo', 'cod', 'codigodebarras', 'ean', 'barras'], nombre: ['nombre', 'descripcion', 'producto', 'articulo'], precio: ['precio', 'precioventa', 'venta', 'pvp'], costo: ['costo', 'preciocosto', 'compra'], stock: ['stock', 'cantidad', 'existencia'], minimo: ['minimo', 'stockminimo', 'min'], proveedor: ['proveedor', 'prov'], rubro: ['rubro', 'categoria', 'familia'], bulto: ['bulto', 'unidadesporbulto', 'uxb'] };
  const col = {};
  for (const [k, al] of Object.entries(alias)) { const i = cab.findIndex(h => al.includes(h)); if (i >= 0) col[k] = i; }
  if (col.nombre === undefined && col.codigo === undefined) throw new Error('No encontré columnas "codigo" ni "nombre" en la primera fila');
  const ops = [], nuevos = [], movs = []; let actualizados = 0;
  const ahora = new Date().toISOString();
  for (const f of filas.slice(1)) {
    const v = k => col[k] === undefined ? undefined : (f[col[k]] ?? '').trim();
    const codigo = v('codigo') || '';
    const existente = codigo ? prodPorCodigo(codigo) : null;
    if (!existente && !v('nombre')) continue;
    const q = existente ? { ...existente } : { codigo, nombre: '', rubro: '', proveedor: '', costo: 0, precio: 0, stock: 0, minimo: 0, bulto: 1, activo: true, creado: ahora };
    if (v('nombre')) q.nombre = v('nombre');
    for (const k of ['rubro', 'proveedor']) if (v(k) !== undefined) q[k] = v(k);
    for (const k of ['costo', 'precio']) if (v(k)) q[k] = r2(numero(v(k)));
    for (const k of ['minimo']) if (v(k)) q[k] = r3(numero(v(k)));
    if (v('bulto')) q.bulto = Math.max(1, Math.round(numero(v('bulto'))));
    if (v('stock')) {
      const nuevoSt = r3(numero(v('stock'))); const dif = r3(nuevoSt - (q.stock || 0)); q.stock = nuevoSt;
      if (dif) movs.push({ q, mv: { fecha: ahora, tipo: existente ? 'ajuste' : 'inicial', cant: dif, nota: 'Importación CSV' } });
    }
    ops.push(['productos', q]);
    if (existente) { actualizados++; S.productos[S.productos.findIndex(x => x.id === existente.id)] = q; } else nuevos.push(q);
  }
  await DB.guardar(ops);
  S.productos.push(...nuevos);
  if (movs.length) { const mvs = movs.map(({ q, mv }) => ({ ...mv, productoId: q.id })); await DB.guardar(mvs.map(m => ['movimientos', m])); S.movimientos.push(...mvs); }
  return { nuevos: nuevos.length, actualizados };
}

// =====================================================================
// INGRESO DE MERCADERÍA
// =====================================================================
const ingreso = { lineas: [], proveedor: '', comprobante: '' };
VISTAS.ingreso = () => {
  const total = ingreso.lineas.reduce((a, l) => a + l.cant * l.costo, 0);
  return `<div class="encabezado"><div><h1>Ingreso de mercadería</h1><p class="sub">Pasá cada producto que llegó por el lector. Suma al stock y actualiza el costo.</p></div></div>
    <div class="campos" style="margin-bottom:12px">
      <label class="campo"><span>Proveedor</span><input list="dl-prov-i" value="${esc(ingreso.proveedor)}" data-cambio="ingProv"></label>
      <label class="campo"><span>Factura / remito (opcional)</span><input value="${esc(ingreso.comprobante)}" data-cambio="ingComp"></label>
    </div>
    <datalist id="dl-prov-i">${lista('proveedor').map(x => `<option value="${esc(x)}">`).join('')}</datalist>
    <form class="escaner" data-form="escanearIngreso"><input id="scan" autocomplete="off" placeholder="Código o nombre  (12*código = 12 unidades)"><button class="btn primario">Agregar</button></form>
    <div class="tabla-caja"><table>
      <thead><tr><th>Producto</th><th class="num">Stock hoy</th><th class="num">Cantidad</th><th class="num">Costo unit.</th><th class="num">Subtotal</th><th></th></tr></thead>
      <tbody>${ingreso.lineas.map((l, i) => { const p = prodPorId(l.productoId); return `<tr>
        <td><b>${esc(p.nombre)}</b><div class="suave mono" style="font-size:12px">${esc(p.codigo)}</div></td>
        <td class="num">${cant(p.stock)}</td>
        <td class="num"><input class="cant-in" type="number" step="any" min="0" value="${l.cant}" data-cambio="ingCant" data-i="${i}"></td>
        <td class="num"><input class="cant-in" style="width:110px" type="number" step="0.01" min="0" value="${l.costo}" data-cambio="ingCosto" data-i="${i}"></td>
        <td class="num">${plata(l.cant * l.costo)}</td>
        <td><button class="btn chico fantasma" data-acc="ingQuitar" data-i="${i}">✕</button></td></tr>`; }).reverse().join('') || '<tr><td colspan="6" class="vacio">Todavía no pasaste productos</td></tr>'}</tbody>
      ${ingreso.lineas.length ? `<tfoot><tr><td colspan="4">Total a costo</td><td class="num">${plata(total)}</td><td></td></tr></tfoot>` : ''}
    </table></div>
    <div class="fila" style="margin-top:14px;justify-content:flex-end">
      <button class="btn fantasma" data-acc="ingVaciar" ${ingreso.lineas.length ? '' : 'disabled'}>Vaciar</button>
      <button class="btn acento" data-acc="ingConfirmar" ${ingreso.lineas.length ? '' : 'disabled'}>Confirmar ingreso</button>
    </div>`;
};
DESPUES.ingreso = enfocarEscaner;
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
    return abrirModal(`<h2>¿Cuál?</h2><div class="resultados">${enc.map(x => `<button class="btn resultado" data-id="${x.id}"><span><b>${esc(x.nombre)}</b> <span class="suave mono">${esc(x.codigo)}</span></span></button>`).join('')}</div>
      <div class="acciones"><button class="btn fantasma" data-acc="cerrarModal">Cancelar</button></div>`,
      m => m.querySelectorAll('[data-id]').forEach(b => b.onclick = () => { cerrarModal(); agregarIngreso(prodPorId(+b.dataset.id), n); }));
  }
  formProducto({ codigo: /^\d+$/.test(t) ? t : '', nombre: /^\d+$/.test(t) ? '' : t, proveedor: ingreso.proveedor, stock: 0 }, p2 => { if (p2) agregarIngreso(p2, n); else render(); });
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
  const fecha = new Date().toISOString();
  const nota = 'Ingreso' + (ingreso.proveedor ? ' ' + ingreso.proveedor : '') + (ingreso.comprobante ? ' · ' + ingreso.comprobante : '');
  const ops = [], prods = [], movs = [];
  for (const l of ingreso.lineas) {
    const p = { ...prodPorId(l.productoId) };
    p.stock = r3((p.stock || 0) + l.cant);
    if (l.costo > 0) p.costo = l.costo;
    if (ingreso.proveedor && !p.proveedor) p.proveedor = ingreso.proveedor;
    prods.push(p); ops.push(['productos', p]);
    const mv = { fecha, productoId: p.id, tipo: 'ingreso', cant: l.cant, costo: l.costo, nota };
    movs.push(mv); ops.push(['movimientos', mv]);
  }
  await DB.guardar(ops);
  for (const p of prods) S.productos[S.productos.findIndex(x => x.id === p.id)] = p;
  S.movimientos.push(...movs);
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
    const vend = vendidas.get(p.id) || 0, prom = vend / dias, st = p.stock || 0;
    const objetivo = Math.max(prom * diasCob, p.minimo || 0);
    let sug = Math.max(0, Math.ceil(objetivo - st));
    const bulto = p.bulto || 1;
    if (sug > 0 && bulto > 1) sug = Math.ceil(sug / bulto) * bulto;
    return { p, vend, prom, sug, diasStock: prom > 0 ? Math.max(0, st) / prom : null, importe: sug * (p.costo || 0) };
  }).filter(r => r.sug > 0);
  filas.sort((a, b) => (a.p.proveedor || 'zzz').localeCompare(b.p.proveedor || 'zzz') || (a.diasStock ?? 1e9) - (b.diasStock ?? 1e9));
  return { filas, dias };
}
VISTAS.sugerido = () => {
  const { diasHistoria: dh, diasCobertura: dc } = S.config;
  const { filas: todas, dias } = calcularSugerido(dh, dc);
  const provs = [...new Set(todas.map(r => r.p.proveedor || 'Sin proveedor'))];
  const filas = sugProv ? todas.filter(r => (r.p.proveedor || 'Sin proveedor') === sugProv) : todas;
  const total = filas.reduce((a, r) => a + r.importe, 0);
  const urgentes = filas.filter(r => r.diasStock !== null && r.diasStock < 2 || (r.p.stock || 0) <= 0).length;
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
        const chip = (r.p.stock || 0) <= 0 ? '<span class="chip peligro">sin stock</span>' : ds === null ? '<span class="chip neutro">bajo mínimo</span>' : `<span class="chip ${ds < 2 ? 'peligro' : ds < dc ? 'alerta' : 'ok'}">${ds.toFixed(1).replace('.', ',')} días</span>`;
        return `<tr><td><b>${esc(r.p.nombre)}</b><div class="suave mono" style="font-size:12px">${esc(r.p.codigo)}</div></td><td>${esc(r.p.proveedor || '—')}</td>
          <td class="num">${cant(r.p.stock)}</td><td class="num">${cant(r.vend)}</td><td class="num">${r.prom.toFixed(1).replace('.', ',')}</td><td class="num">${chip}</td>
          <td class="num"><b>${cant(r.sug)}</b>${(r.p.bulto || 1) > 1 ? `<div class="suave" style="font-size:11px">${r.sug / r.p.bulto} ${r.sug / r.p.bulto === 1 ? 'bulto' : 'bultos'}</div>` : ''}</td><td class="num">${plata(r.importe)}</td></tr>`;
      }).join('') || '<tr><td colspan="8" class="vacio">No hay nada para pedir con estos parámetros</td></tr>'}</tbody>
    </table></div>`;
};
async function guardarConfig(cambios) { const c = Object.assign({}, S.config, cambios); await DB.guardar([['config', c]]); S.config = c; }
CAMBIOS.sugHist = async el => { await guardarConfig({ diasHistoria: Math.max(1, Math.round(numero(el.value)) || 30) }); render(); };
CAMBIOS.sugCob = async el => { await guardarConfig({ diasCobertura: Math.max(1, Math.round(numero(el.value)) || 7) }); render(); };
CAMBIOS.sugProv = el => { sugProv = el.value; render(); };
function filasSugeridoActual() { const { filas } = calcularSugerido(S.config.diasHistoria, S.config.diasCobertura); return sugProv ? filas.filter(r => (r.p.proveedor || 'Sin proveedor') === sugProv) : filas; }
ACC.sugWhatsapp = async () => {
  const grupos = {};
  for (const r of filasSugeridoActual()) (grupos[r.p.proveedor || 'Sin proveedor'] ||= []).push(r);
  const txt = Object.entries(grupos).map(([prov, rs]) => `*Pedido ${S.config.negocio} — ${prov}*\n` + rs.map(r => `• ${(r.p.bulto || 1) > 1 ? (r.sug / r.p.bulto) + (r.sug / r.p.bulto === 1 ? ' bulto (' : ' bultos (') + r.sug + ' u.)' : r.sug + ' u.'} ${r.p.nombre}`).join('\n')).join('\n\n');
  await copiar(txt); aviso('Pedido copiado: pegalo en WhatsApp');
};
ACC.sugCSV = () => {
  const filas = [['Proveedor', 'Código', 'Producto', 'Stock', 'Vendido', 'Promedio por día', 'Pedir (unidades)', 'Bultos', 'Costo unitario', 'Costo estimado']]
    .concat(filasSugeridoActual().map(r => [r.p.proveedor || '', r.p.codigo, r.p.nombre, r.p.stock, r.vend, r.prom.toFixed(2), r.sug, r.sug / (r.p.bulto || 1), r.p.costo || 0, r.importe.toFixed(2)]));
  descargar('sugerido-compra-' + hoy() + '.csv', aCSV(filas), 'text/csv');
};
ACC.sugImprimir = () => {
  const fs = filasSugeridoActual();
  imprimir(`<h1>${esc(S.config.negocio)} — Sugerido de compra</h1><p>${fechaHora(new Date().toISOString())} · ${S.config.diasCobertura} días a cubrir${sugProv ? ' · ' + esc(sugProv) : ''}</p>
    <table><thead><tr><th>Proveedor</th><th>Código</th><th>Producto</th><th>Stock</th><th>Pedir</th><th>Costo est.</th></tr></thead>
    <tbody>${fs.map(r => `<tr><td>${esc(r.p.proveedor || '')}</td><td>${esc(r.p.codigo)}</td><td>${esc(r.p.nombre)}</td><td>${cant(r.p.stock)}</td><td><b>${cant(r.sug)}</b></td><td>${plata(r.importe)}</td></tr>`).join('')}</tbody>
    <tfoot><tr><td colspan="5">Total</td><td>${plata(fs.reduce((a, r) => a + r.importe, 0))}</td></tr></tfoot></table>`);
};

// =====================================================================
// CAJA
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
function pedirAperturaCaja(despues) {
  const ult = S.cajas.filter(c => c.cerrada).sort((a, b) => b.id - a.id)[0];
  abrirModal(`<h2>Abrir caja</h2><p class="suave">¿Con cuánto efectivo arrancás?${ult ? ` La caja anterior cerró con <b class="mono">${plata(ult.contado)}</b> contados.` : ''}</p>
    <form data-form="abrirCaja" class="grilla"><label class="campo"><span>Efectivo inicial</span><input name="inicial" type="number" step="0.01" min="0" value="0" autofocus></label>
    <div class="acciones"><button type="button" class="btn fantasma" data-acc="cerrarModal">Cancelar</button><button class="btn primario">Abrir caja</button></div></form>`);
  pendienteTrasAbrir = despues || null;
}
let pendienteTrasAbrir = null;
FORMS.abrirCaja = async f => {
  if (cajaAbierta()) return cerrarModal();
  const c = { abierta: new Date().toISOString(), inicial: r2(numero(f.inicial.value)), egresos: [], cerrada: null };
  await DB.guardar([['cajas', c]]); S.cajas.push(c);
  const sig = pendienteTrasAbrir; pendienteTrasAbrir = null;
  cerrarModal(); aviso('Caja abierta'); render();
  if (sig) sig();
};
VISTAS.caja = () => {
  const c = cajaAbierta();
  const historial = S.cajas.filter(x => x.cerrada).sort((a, b) => b.id - a.id).slice(0, 30);
  const tablaHist = `<h2 style="margin-top:24px">Cierres anteriores</h2><div class="tabla-caja"><table>
    <thead><tr><th>Apertura</th><th>Cierre</th><th class="num">Ventas</th><th class="num">Efectivo</th><th class="num">Transferencia</th><th class="num">Contado</th><th class="num">Diferencia</th></tr></thead>
    <tbody>${historial.map(x => { const d = x.diferencia; return `<tr class="clic" data-acc="verCierre" data-id="${x.id}"><td>${fechaHora(x.abierta)}</td><td>${fechaHora(x.cerrada)}</td><td class="num">${x.resumen.ventas}</td><td class="num">${plata(x.resumen.efectivo)}</td><td class="num">${plata(x.resumen.transferencia)}</td><td class="num">${plata(x.contado)}</td><td class="num"><span class="chip ${Math.abs(d) < 0.01 ? 'ok' : d < 0 ? 'peligro' : 'alerta'}">${plata(d)}</span></td></tr>`; }).join('') || '<tr><td colspan="7" class="vacio">Todavía no cerraste ninguna caja</td></tr>'}</tbody></table></div>`;
  if (!c) return `<div class="encabezado"><div><h1>Caja</h1><p class="sub">La caja está cerrada.</p></div><button class="btn acento" data-acc="abrirCaja">Abrir caja</button></div>${tablaHist}`;
  const r = resumenCaja(c);
  return `<div class="encabezado"><div><h1>Caja</h1><p class="sub">Abierta el ${fechaHora(c.abierta)}</p></div>
      <div class="fila"><button class="btn" data-acc="egreso">Registrar retiro / gasto</button><button class="btn acento" data-acc="cerrarCaja">Cerrar caja</button></div></div>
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
  c.egresos = [...(c.egresos || []), { fecha: new Date().toISOString(), monto: r2(numero(f.monto.value)), motivo: f.motivo.value.trim() }];
  await DB.guardar([['cajas', c]]); S.cajas[S.cajas.findIndex(x => x.id === c.id)] = c;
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
      const cerrada = { ...c, cerrada: new Date().toISOString(), contado, diferencia: r2(contado - r.esperado), nota: f.nota.value.trim(), resumen: r };
      await DB.guardar([['cajas', cerrada]]); S.cajas[S.cajas.findIndex(x => x.id === c.id)] = cerrada;
      cerrarModal(); render(); verCierre(cerrada, true);
    };
  });
};
ACC.verCierre = el => verCierre(S.cajas.find(x => x.id === +el.dataset.id));
function htmlCierre(c) {
  const r = c.resumen;
  return `<h1>${esc(S.config.negocio)} — Cierre de caja</h1>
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
    <div class="acciones">${recien ? '<button class="btn" data-acc="respaldo">Descargar respaldo</button>' : ''}<button class="btn" id="imp">Imprimir</button><button class="btn primario" data-acc="cerrarModal" autofocus>Listo</button></div>`,
    m => { $('#imp', m).onclick = () => imprimir(htmlCierre(c)); });
}

// =====================================================================
// VENTAS (historial)
// =====================================================================
let diaVentas = null;
VISTAS.ventas = () => {
  const dia = diaVentas || hoy();
  const vs = S.ventas.filter(v => v.dia === dia).sort((a, b) => b.numero - a.numero);
  const ok = vs.filter(v => !v.anulada);
  const tot = k => ok.reduce((a, v) => a + v[k], 0);
  const ganancia = ok.reduce((a, v) => a + v.items.reduce((b, i) => b + i.cant * (i.precio - (i.costo || 0)), 0), 0);
  return `<div class="encabezado"><div><h1>Ventas</h1><p class="sub">Tocá una venta para ver el detalle o anularla.</p></div>
    <label class="campo"><span>Día</span><input type="date" value="${dia}" data-cambio="diaVentas"></label></div>
    <div class="kpis">
      <div class="kpi"><div class="label">Ventas</div><div class="valor">${ok.length}</div></div>
      <div class="kpi"><div class="label">Efectivo</div><div class="valor">${plata(tot('efectivo'))}</div></div>
      <div class="kpi"><div class="label">Transferencia</div><div class="valor">${plata(tot('transferencia'))}</div></div>
      <div class="kpi fuerte"><div class="label">Total</div><div class="valor">${plata(tot('total'))}</div></div>
      <div class="kpi"><div class="label">Ganancia bruta</div><div class="valor">${plata(ganancia)}</div></div>
    </div>
    <div class="tabla-caja"><table>
      <thead><tr><th>N°</th><th>Hora</th><th>Productos</th><th>Medio</th><th class="num">Total</th></tr></thead>
      <tbody>${vs.map(v => `<tr class="clic ${v.anulada ? 'anulada' : ''}" data-acc="verVenta" data-id="${v.id}"><td class="mono">${v.numero}</td><td class="mono">${hora(v.fecha)}</td>
        <td>${esc(v.items.slice(0, 3).map(i => cant(i.cant) + ' ' + i.nombre).join(', '))}${v.items.length > 3 ? ` y ${v.items.length - 3} más` : ''}</td>
        <td>${v.anulada ? '<span class="chip peligro">anulada</span>' : `<span class="chip ${v.medio === 'transferencia' ? 'info' : v.medio === 'mixto' ? 'alerta' : 'ok'}">${v.medio}</span>`}</td><td class="num">${plata(v.total)}</td></tr>`).join('') || '<tr><td colspan="5" class="vacio">No hay ventas ese día</td></tr>'}</tbody>
    </table></div>`;
};
CAMBIOS.diaVentas = el => { diaVentas = el.value || null; render(); };
ACC.verVenta = el => {
  const v = S.ventas.find(x => x.id === +el.dataset.id);
  const caja = S.cajas.find(c => c.id === v.cajaId);
  const puedeAnular = !v.anulada && caja && !caja.cerrada;
  abrirModal(`<h2>Venta N° <span class="mono">${v.numero}</span> ${v.anulada ? '<span class="chip peligro">anulada</span>' : ''}</h2><p class="suave">${fechaHora(v.fecha)}</p>
    <div class="tabla-caja"><table><thead><tr><th>Producto</th><th class="num">Cant.</th><th class="num">Precio</th><th class="num">Subtotal</th></tr></thead>
    <tbody>${v.items.map(i => `<tr><td>${esc(i.nombre)}</td><td class="num">${cant(i.cant)}</td><td class="num">${plata(i.precio)}</td><td class="num">${plata(i.cant * i.precio)}</td></tr>`).join('')}</tbody>
    <tfoot><tr><td colspan="3">Total</td><td class="num">${plata(v.total)}</td></tr></tfoot></table></div>
    <p>Efectivo <b class="mono">${plata(v.efectivo)}</b> · Transferencia <b class="mono">${plata(v.transferencia)}</b>${v.vuelto ? ` · Vuelto <b class="mono">${plata(v.vuelto)}</b>` : ''}</p>
    ${!v.anulada && !puedeAnular ? '<p class="suave">No se puede anular: la caja de esa venta ya está cerrada.</p>' : ''}
    <div class="acciones">${puedeAnular ? '<button class="btn peligro" id="anular">Anular venta</button>' : ''}<button class="btn primario" data-acc="cerrarModal" autofocus>Cerrar</button></div>`,
    m => { const b = $('#anular', m); if (b) b.onclick = () => anularVenta(v); });
};
async function anularVenta(v) {
  cerrarModal();
  if (!await confirmar('Anular venta N° ' + v.numero, 'Los productos vuelven al stock y la venta deja de contar en la caja.', 'Anular')) return;
  const fecha = new Date().toISOString();
  const nv = { ...v, anulada: true, fechaAnulacion: fecha };
  const ops = [['ventas', nv]], prods = [], movs = [];
  for (const it of v.items) {
    if (!it.productoId) continue;
    const p = { ...prodPorId(it.productoId) }; p.stock = r3((p.stock || 0) + it.cant);
    prods.push(p); ops.push(['productos', p]);
    const mv = { fecha, productoId: p.id, tipo: 'anulacion', cant: it.cant, nota: 'Anulación venta N° ' + v.numero };
    movs.push(mv); ops.push(['movimientos', mv]);
  }
  await DB.guardar(ops);
  S.ventas[S.ventas.findIndex(x => x.id === v.id)] = nv;
  for (const p of prods) S.productos[S.productos.findIndex(x => x.id === p.id)] = p;
  S.movimientos.push(...movs);
  aviso('Venta anulada'); render();
}

// =====================================================================
// AJUSTES
// =====================================================================
VISTAS.ajustes = () => `<h1>Ajustes</h1><p class="sub">Los datos se guardan en esta computadora, dentro del navegador.</p>
  <div class="grilla" style="max-width:720px">
    <div class="card"><h2>Negocio</h2>
      <form data-form="negocio" class="fila"><input name="negocio" value="${esc(S.config.negocio)}" style="flex:1"><button class="btn primario">Guardar</button></form></div>
    <div class="card"><h2>Respaldo</h2>
      <p class="suave">Bajá un respaldo seguido (por ejemplo al cerrar la caja) y guardalo en un pendrive o en el Drive. Si se borra el navegador, con ese archivo recuperás todo.</p>
      <p>Último respaldo: <b>${S.config.ultimoRespaldo ? fechaHora(S.config.ultimoRespaldo) : 'nunca'}</b></p>
      <div class="fila"><button class="btn primario" data-acc="respaldo">Descargar respaldo</button><button class="btn" data-acc="restaurar">Restaurar un respaldo</button></div></div>
    <div class="card"><h2>Probar el sistema</h2>
      <p class="suave">Carga 16 productos de kiosco y 30 días de ventas inventadas para ver cómo funciona el sugerido. Solo se puede si no hay productos cargados.</p>
      <div class="fila"><button class="btn" data-acc="demo" ${S.productos.length ? 'disabled' : ''}>Cargar datos de prueba</button><button class="btn peligro" data-acc="borrarTodo">Borrar todo</button></div></div>
  </div>`;
FORMS.negocio = async f => { await guardarConfig({ negocio: f.negocio.value.trim() || 'Mi negocio' }); aviso('Guardado'); render(); };
ACC.respaldo = async () => {
  const datos = { app: 'mas-negocios', version: 1, fecha: new Date().toISOString(), productos: S.productos, ventas: S.ventas, movimientos: S.movimientos, cajas: S.cajas, config: S.config };
  descargar(`respaldo-mas-negocios-${hoy()}.json`, JSON.stringify(datos), 'application/json');
  await guardarConfig({ ultimoRespaldo: datos.fecha });
  if (ruta === 'ajustes') render();
};
ACC.restaurar = () => abrirModal(`<h2>Restaurar respaldo</h2><p class="nota">Reemplaza TODO lo que hay ahora por lo del archivo.</p>
  <input type="file" id="arch-resp" accept=".json"><div class="acciones"><button class="btn fantasma" data-acc="cerrarModal">Cancelar</button></div>`, m => {
  $('#arch-resp', m).onchange = async e => {
    try {
      const d = JSON.parse(await e.target.files[0].text());
      if (d.app !== 'mas-negocios') throw new Error('Ese archivo no es un respaldo de MAS Negocios');
      await reemplazarTodo(d);
      cerrarModal(); aviso('Respaldo restaurado'); render();
    } catch (err) { aviso(err.message, true); }
  };
});
async function reemplazarTodo(d) {
  const ops = [];
  for (const s of ['productos', 'ventas', 'movimientos', 'cajas', 'config']) ops.push([s, null, 'vaciar']);
  for (const s of ['productos', 'ventas', 'movimientos', 'cajas']) for (const o of d[s] || []) ops.push([s, o]);
  ops.push(['config', Object.assign({}, CONFIG_BASE, d.config || {}, { k: 'general' })]);
  await DB.guardar(ops);
  await cargarTodo();
  carrito = []; ingreso.lineas = []; ultimaVenta = null;
}
ACC.borrarTodo = async () => {
  if (!await confirmar('Borrar todo', 'Se borran productos, ventas, cajas y movimientos de esta computadora. <b>No se puede deshacer.</b> Bajá un respaldo antes.', 'Borrar todo')) return;
  await reemplazarTodo({});
  aviso('Datos borrados'); render();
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
    ['7790310000555', 'Palitos salados 100 g', 'Snacks', 'Snacks SRL', 520, 950, 6, 12],
    ['7790070012300', 'Galletitas de agua 150 g', 'Almacén', 'Almacén Mayorista', 480, 850, 18, 20],
    ['7790070412308', 'Galletitas dulces rellenas', 'Almacén', 'Almacén Mayorista', 650, 1150, 14, 20],
    ['7791234000017', 'Pañuelitos descartables', 'Varios', 'Almacén Mayorista', 280, 550, 12, 24],
    ['7791234000024', 'Encendedor', 'Varios', 'Almacén Mayorista', 350, 700, 15, 50],
    ['7791234000031', 'Pilas AA x 2', 'Varios', 'Almacén Mayorista', 900, 1700, 6, 12],
  ];
  const ahora = new Date().toISOString();
  const prods = base.map(([codigo, nombre, rubro, proveedor, costo, precio, stock, bulto]) => ({ codigo, nombre, rubro, proveedor, costo, precio, stock, minimo: Math.ceil(stock / 4), bulto, activo: true, creado: ahora }));
  await DB.guardar(prods.map(p => ['productos', p]));
  S.productos.push(...prods);
  const peso = [9, 3, 6, 4, 8, 5, 3, 2, 4, 2, 1, 3, 2, 1, 2, 0.5];
  const ventas = []; let n = S.config.ultimoNumero;
  for (let d = 30; d >= 1; d--) {
    const dia = new Date(); dia.setDate(dia.getDate() - d);
    if (dia.getDay() === 0) continue;
    const cuantas = 12 + Math.floor(Math.random() * 14);
    for (let k = 0; k < cuantas; k++) {
      dia.setHours(8 + Math.floor(Math.random() * 13), Math.floor(Math.random() * 60), 0, 0);
      const items = [];
      const lineas = 1 + Math.floor(Math.random() * 3);
      for (let j = 0; j < lineas; j++) {
        let x = Math.random() * peso.reduce((a, b) => a + b, 0), i = 0;
        while ((x -= peso[i]) > 0) i++;
        const p = prods[i];
        if (items.some(it => it.productoId === p.id)) continue;
        items.push({ productoId: p.id, codigo: p.codigo, nombre: p.nombre, cant: 1 + (Math.random() < 0.2 ? 1 : 0), precio: p.precio, costo: p.costo });
      }
      const total = r2(items.reduce((a, it) => a + it.cant * it.precio, 0));
      const tr = Math.random() < 0.35;
      ventas.push({ numero: ++n, fecha: dia.toISOString(), dia: diaLocal(dia), items, total, efectivo: tr ? 0 : total, transferencia: tr ? total : 0, recibido: tr ? 0 : total, vuelto: 0, medio: tr ? 'transferencia' : 'efectivo', cajaId: null, anulada: false, demo: true });
    }
  }
  ventas.sort((a, b) => a.fecha.localeCompare(b.fecha)); ventas.forEach((v, i) => { v.numero = S.config.ultimoNumero + i + 1; });
  const conf = Object.assign({}, S.config, { ultimoNumero: S.config.ultimoNumero + ventas.length });
  await DB.guardar([...ventas.map(v => ['ventas', v]), ['config', conf]]);
  S.ventas.push(...ventas); S.config = conf;
  aviso(`Cargados ${prods.length} productos y ${ventas.length} ventas de prueba`); render();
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
  if (e.key === 'Escape' && !$('#modal').hidden) { e.preventDefault(); cerrarModal(); return; }
  if (!$('#modal').hidden) return;
  if (e.key === 'F2' && ruta === 'vender') { e.preventDefault(); ACC.cobrar(); return; }
  // si el lector dispara con el foco fuera de un campo, mandamos lo leído al buscador
  const enCampo = /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement?.tagName);
  if (!enCampo && e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey && $('#scan')) $('#scan').focus();
});
window.addEventListener('hashchange', () => { resultadosVenta = []; render(); });

(async () => {
  try { await DB.abrir(); await cargarTodo(); render(); }
  catch (err) { $('#vista').innerHTML = `<div class="card"><h1>No se pudo abrir la base</h1><p>${esc(err.message)}</p></div>`; }
})();
