# MAS Negocios — cómo se publica

App web estática (GitHub Pages) + Supabase global (proyecto `mas-consultorios`, mpfrcnrdlyjmrlxpttrb), igual que MAS Consultorios.

## Primera vez
1. **Supabase → SQL Editor**: correr `supabase/negocios.sql` (se puede correr más de una vez).
   Agrega `producto` a `lic_licencias` (las de Consultorios quedan como `consultorios`) y crea `neg_*`.
2. **GitHub**: repo público `MAS-solution/mas-negocios` con estos archivos → Settings → Pages (rama main, raíz).
   El archivo `CNAME` ya dice `negocios.mas-web.com.ar`.
3. **Cloudflare** (mas-web.com.ar): CNAME `negocios` → `mas-solution.github.io` (solo DNS, sin proxy). Después, en Pages, forzar HTTPS.
4. **Google Cloud → credenciales → cliente OAuth** (el mismo de Consultorios): agregar el origen `https://negocios.mas-web.com.ar`.
5. **Panel de licencias** (`Documents/mas-licencias`): publicar la versión con "Producto" (solo DESPUÉS del paso 1).

## Dar una licencia
Panel de licencias → + Nueva → Producto: MAS Negocios → mail de Google del dueño → "Usuarios extra" = cuántos cajeros puede sumar.

## Probar sin tocar la nube
- `node supabase/prueba_sql.mjs` → prueba el SQL en un Postgres local (34 pruebas).
- `node supabase/servidor_prueba.mjs` → abrir `http://127.0.0.1:4811/?dev&email=dueno@prueba.com`
  (otra "compu": `http://localhost:4811/?dev&email=...`). Licencias de prueba: dueno@prueba.com (2 cajeros), vencido@prueba.com.
- Sin servidor ni login: abrir con cualquier servidor local `/?prueba` (y `&rol=cajero`).

## Actualizar
Cambiar `VERSION` en `app.js` y la constante `CACHE` en `sw.js`, commit y push. Si cambian los términos: subir `TERMINOS_V` (el dueño los vuelve a aceptar).
