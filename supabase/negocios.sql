-- MAS Negocios — base en el Supabase global (proyecto mas-consultorios, mpfrcnrdlyjmrlxpttrb).
-- Se puede correr más de una vez. No toca datos de MAS Consultorios: solo agrega la columna "producto"
-- a las licencias (todas las que ya existen quedan como 'consultorios').

-- =====================================================================
-- 1) Licencias por producto
-- =====================================================================
alter table public.lic_licencias add column if not exists producto text not null default 'consultorios';
do $$ begin
  alter table public.lic_licencias add constraint lic_producto_ok check (producto in ('consultorios', 'negocios'));
exception when duplicate_object then null; end $$;
-- antes: un mail = una licencia online. Ahora: un mail = una licencia online POR producto.
drop index if exists public.lic_email_online;
create unique index if not exists lic_email_online_prod on public.lic_licencias (producto, lower(email)) where tipo = 'online';

-- MAS Consultorios: igual que antes, pero mira solo licencias de Consultorios.
create or replace function public.licencia_online()
returns jsonb language plpgsql security definer set search_path = public as $$
declare em text := lower(coalesce(auth.jwt()->>'email', '')); l public.lic_licencias;
begin
  if em = '' then return jsonb_build_object('estado', 'sin-sesion'); end if;
  select * into l from public.lic_licencias where tipo = 'online' and producto = 'consultorios' and lower(email) = em limit 1;
  if not found then return jsonb_build_object('estado', 'sin-licencia', 'email', em); end if;
  update public.lic_licencias set ultimo_uso = now(), usos = usos + 1 where id = l.id;
  if not l.activo then return jsonb_build_object('estado', 'suspendida', 'nombre', l.nombre); end if;
  if l.vence < public.lic_hoy() then return jsonb_build_object('estado', 'vencida', 'nombre', l.nombre, 'vence', l.vence); end if;
  return jsonb_build_object('estado', 'ok', 'nombre', l.nombre, 'vence', l.vence, 'email', em, 'terminos', l.terminos_version);
end $$;
revoke execute on function public.licencia_online() from public, anon;
grant  execute on function public.licencia_online() to authenticated;

create or replace function public.aceptar_terminos(p_version text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare em text := lower(coalesce(auth.jwt()->>'email', '')); n int;
begin
  if em = '' or coalesce(length(p_version), 0) not between 6 and 20 then
    return jsonb_build_object('ok', false);
  end if;
  update public.lic_licencias set terminos_version = p_version, terminos_fecha = now()
   where tipo = 'online' and producto = 'consultorios' and lower(email) = em;
  get diagnostics n = row_count;
  return jsonb_build_object('ok', n > 0);
end $$;
revoke execute on function public.aceptar_terminos(text) from public, anon;
grant  execute on function public.aceptar_terminos(text) to authenticated;

-- =====================================================================
-- 2) Tablas de MAS Negocios
-- =====================================================================
-- Un negocio por licencia. El dueño entra con el mail de la licencia; los cajeros, con el suyo.
create table if not exists public.neg_negocios (
  id          uuid primary key default gen_random_uuid(),
  licencia_id bigint not null unique references public.lic_licencias on delete cascade,
  creado      timestamptz not null default now()
);

create table if not exists public.neg_usuarios (          -- cajeros (el dueño no va acá)
  negocio_id uuid not null references public.neg_negocios on delete cascade,
  email      text not null,
  nombre     text,
  ultimo_uso timestamptz,
  creado     timestamptz not null default now(),
  primary key (negocio_id, email)
);
create unique index if not exists neg_usuarios_email on public.neg_usuarios (lower(email));

-- Todos los datos del negocio (productos, ventas, movimientos de stock, cajas, configuración).
-- Cada registro es un JSON; la app guarda y trae cambios por "actualizado".
create table if not exists public.neg_datos (
  negocio_id  uuid not null references public.neg_negocios on delete cascade,
  tabla       text not null check (tabla in ('productos', 'ventas', 'movimientos', 'cajas', 'config')),
  id          text not null check (length(id) between 1 and 64),
  datos       jsonb not null,
  actualizado timestamptz not null default clock_timestamp(),
  primary key (negocio_id, tabla, id)
);
create index if not exists neg_datos_cambios on public.neg_datos (negocio_id, actualizado);

-- Nadie toca las tablas directo: solo las funciones de abajo (y Walter con service_role / el panel).
alter table public.neg_negocios enable row level security;
alter table public.neg_usuarios enable row level security;
alter table public.neg_datos    enable row level security;
revoke all on public.neg_negocios, public.neg_usuarios, public.neg_datos from anon, authenticated;

-- =====================================================================
-- 3) Funciones
-- =====================================================================
-- Interna: negocio de quien llama, solo si la licencia está activa y al día. Si p_dueno, solo para el dueño.
create or replace function public.neg_mi_negocio(p_dueno boolean default false)
returns uuid language plpgsql stable security definer set search_path = public as $$
declare em text := lower(coalesce(auth.jwt()->>'email', '')); nid uuid; l public.lic_licencias;
begin
  if em = '' then return null; end if;
  select * into l from public.lic_licencias
   where tipo = 'online' and producto = 'negocios' and lower(email) = em limit 1;
  if found then select id into nid from public.neg_negocios where licencia_id = l.id; end if;
  if nid is null then
    if p_dueno then return null; end if;
    select u.negocio_id into nid from public.neg_usuarios u where lower(u.email) = em limit 1;
    if nid is null then return null; end if;
    select ll.* into l from public.lic_licencias ll join public.neg_negocios n on n.licencia_id = ll.id where n.id = nid;
  end if;
  if not l.activo or l.vence < public.lic_hoy() then return null; end if;
  return nid;
end $$;
revoke execute on function public.neg_mi_negocio(boolean) from public, anon, authenticated;

-- La llama la app después de entrar con Google.
-- estado: sin-sesion | sin-licencia | suspendida | vencida | ok
create or replace function public.neg_entrar()
returns jsonb language plpgsql security definer set search_path = public as $$
declare em text := lower(coalesce(auth.jwt()->>'email', '')); l public.lic_licencias; nid uuid; rol text := 'dueno'; nom text;
begin
  if em = '' then return jsonb_build_object('estado', 'sin-sesion'); end if;
  select * into l from public.lic_licencias where tipo = 'online' and producto = 'negocios' and lower(email) = em limit 1;
  if found then
    insert into public.neg_negocios (licencia_id) values (l.id) on conflict (licencia_id) do nothing;
    select id into nid from public.neg_negocios where licencia_id = l.id;
  else
    select u.negocio_id, u.nombre into nid, nom from public.neg_usuarios u where lower(u.email) = em limit 1;
    if nid is null then return jsonb_build_object('estado', 'sin-licencia', 'email', em); end if;
    rol := 'cajero';
    select ll.* into l from public.lic_licencias ll join public.neg_negocios n on n.licencia_id = ll.id where n.id = nid;
    update public.neg_usuarios set ultimo_uso = now() where negocio_id = nid and lower(email) = em;
  end if;
  update public.lic_licencias set ultimo_uso = now(), usos = usos + 1 where id = l.id;
  if not l.activo then return jsonb_build_object('estado', 'suspendida', 'nombre', l.nombre, 'rol', rol); end if;
  if l.vence < public.lic_hoy() then return jsonb_build_object('estado', 'vencida', 'nombre', l.nombre, 'vence', l.vence, 'rol', rol); end if;
  return jsonb_build_object('estado', 'ok', 'negocio', nid, 'rol', rol, 'nombre', l.nombre, 'usuario', nom, 'vence', l.vence,
    'email', em, 'terminos', l.terminos_version, 'hoy', public.lic_hoy(), 'max_usuarios', l.max_equipos);
end $$;
revoke execute on function public.neg_entrar() from public, anon;
grant  execute on function public.neg_entrar() to authenticated;

-- Términos: los acepta el dueño (queda en su licencia).
create or replace function public.neg_aceptar_terminos(p_version text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare em text := lower(coalesce(auth.jwt()->>'email', '')); n int;
begin
  if em = '' or coalesce(length(p_version), 0) not between 6 and 20 then return jsonb_build_object('ok', false); end if;
  update public.lic_licencias set terminos_version = p_version, terminos_fecha = now()
   where tipo = 'online' and producto = 'negocios' and lower(email) = em;
  get diagnostics n = row_count;
  return jsonb_build_object('ok', n > 0);
end $$;
revoke execute on function public.neg_aceptar_terminos(text) from public, anon;
grant  execute on function public.neg_aceptar_terminos(text) to authenticated;

-- Guarda (o pisa) registros. p_filas = [{tabla, id, datos}, ...] (hasta 500 por vez).
create or replace function public.neg_guardar(p_filas jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare nid uuid := public.neg_mi_negocio(false); n int;
begin
  if nid is null then raise exception 'Licencia no válida' using errcode = '42501'; end if;
  if jsonb_typeof(p_filas) <> 'array' or jsonb_array_length(p_filas) > 500 then raise exception 'Lote inválido'; end if;
  insert into public.neg_datos (negocio_id, tabla, id, datos, actualizado)
  select nid, f->>'tabla', f->>'id', f->'datos', clock_timestamp() from jsonb_array_elements(p_filas) f
  on conflict (negocio_id, tabla, id) do update set datos = excluded.datos, actualizado = excluded.actualizado;
  get diagnostics n = row_count;
  return jsonb_build_object('ok', true, 'n', n);
end $$;
revoke execute on function public.neg_guardar(jsonb) from public, anon;
grant  execute on function public.neg_guardar(jsonb) to authenticated;

-- Trae lo que cambió desde p_desde (inclusive), en orden, de a p_limite.
create or replace function public.neg_cambios(p_desde timestamptz, p_limite int default 1000)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare nid uuid := public.neg_mi_negocio(false); r jsonb;
begin
  if nid is null then raise exception 'Licencia no válida' using errcode = '42501'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('t', x.tabla, 'id', x.id, 'd', x.datos, 'a', x.actualizado) order by x.actualizado), '[]'::jsonb) into r
    from (select tabla, id, datos, actualizado from public.neg_datos
           where negocio_id = nid and actualizado >= coalesce(p_desde, '-infinity'::timestamptz)
           order by actualizado limit least(greatest(coalesce(p_limite, 1000), 1), 2000)) x;
  return jsonb_build_object('filas', r, 'ahora', clock_timestamp());
end $$;
revoke execute on function public.neg_cambios(timestamptz, int) from public, anon;
grant  execute on function public.neg_cambios(timestamptz, int) to authenticated;

-- Cajeros (solo el dueño). Cupo = max_equipos de la licencia.
create or replace function public.neg_usuarios_lista()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare nid uuid := public.neg_mi_negocio(true);
begin
  if nid is null then raise exception 'Solo el dueño' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('email', email, 'nombre', nombre, 'ultimo_uso', ultimo_uso) order by creado)
                     from public.neg_usuarios where negocio_id = nid), '[]'::jsonb);
end $$;
revoke execute on function public.neg_usuarios_lista() from public, anon;
grant  execute on function public.neg_usuarios_lista() to authenticated;

create or replace function public.neg_usuario_agregar(p_email text, p_nombre text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare nid uuid := public.neg_mi_negocio(true); em text := lower(trim(coalesce(p_email, ''))); cupo int; n int;
begin
  if nid is null then raise exception 'Solo el dueño' using errcode = '42501'; end if;
  if em !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then return jsonb_build_object('ok', false, 'error', 'Mail inválido'); end if;
  if exists (select 1 from public.lic_licencias where tipo = 'online' and producto = 'negocios' and lower(email) = em) then
    return jsonb_build_object('ok', false, 'error', 'Ese mail es dueño de un negocio');
  end if;
  if exists (select 1 from public.neg_usuarios where lower(email) = em) then
    return jsonb_build_object('ok', false, 'error', 'Ese mail ya está en un negocio');
  end if;
  select ll.max_equipos into cupo from public.lic_licencias ll join public.neg_negocios ng on ng.licencia_id = ll.id where ng.id = nid;
  select count(*) into n from public.neg_usuarios where negocio_id = nid;
  if n >= cupo then return jsonb_build_object('ok', false, 'error', 'Tu plan permite ' || cupo || ' usuario(s) además de vos'); end if;
  insert into public.neg_usuarios (negocio_id, email, nombre) values (nid, em, nullif(left(trim(p_nombre), 60), ''));
  return jsonb_build_object('ok', true);
end $$;
revoke execute on function public.neg_usuario_agregar(text, text) from public, anon;
grant  execute on function public.neg_usuario_agregar(text, text) to authenticated;

create or replace function public.neg_usuario_quitar(p_email text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare nid uuid := public.neg_mi_negocio(true); n int;
begin
  if nid is null then raise exception 'Solo el dueño' using errcode = '42501'; end if;
  delete from public.neg_usuarios where negocio_id = nid and lower(email) = lower(trim(p_email));
  get diagnostics n = row_count;
  return jsonb_build_object('ok', n > 0);
end $$;
revoke execute on function public.neg_usuario_quitar(text) from public, anon;
grant  execute on function public.neg_usuario_quitar(text) to authenticated;
