# COLLECTIBLES 2026 — FLEX MULTIPROVIDER & LOGIBOT RELEASE READINESS

**Fecha:** 2026-12-16  
**Rama:** `feat/flex-multiprovider-logibot` (publicada en `origin/feat/flex-multiprovider-logibot`, base `main @ 9673c063`, sin merge a `main`)  
**Supabase Staging:** `csnudufkpfzveoonjumy` *(migraciones y 5 Edge Functions desplegadas)*  
**Supabase Producción:** `cobtsgkwcftvexaarwmo` *(intacto — sin cambios ni despliegues)*  

---

## 1. Acceso inmediato al Admin de Staging (Prioridad Inmediata)

### Opción recomendada (100% aislada a Staging `csnudufkpfzveoonjumy`)
1. Levantar el frontend local en modo Staging (lee `frontend/.env.staging` con `VITE_SUPABASE_URL=https://csnudufkpfzveoonjumy.supabase.co`):
   ```powershell
   cd c:\Projects\Collectibles2026\frontend
   npm run dev -- --mode staging
   ```
2. Abrir en el navegador:
   - **Login:** `http://localhost:5173/login` *(iniciar sesión con cuenta admin de Staging, por ejemplo `juanmacastillo2008@gmail.com`)*
   - **AdminLogistics → Proveedores Flex:** `http://localhost:5173/admin/logistics` → pestaña **`Flex (Proveedores)`**

### Vercel Preview de la rama
- **Deployment Vercel (`9c8d00f1`):** `https://vercel.com/juans-projects-05818af2/collectibles-ecommerce/4Vat6krkDVP6FT2VJtYtp6MtL4Dy`
- **Advertencia obligatoria:** Antes de ingresar credenciales en el Preview de Vercel, confirmar en Vercel Dashboard que las variables de entorno `Preview` (`VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY`) apunten a `csnudufkpfzveoonjumy` y **no** a Producción (`cobtsgkwcftvexaarwmo`). Si no están aisladas, utilizar la **Opción recomendada (`npm run dev -- --mode staging`)**.

---

## 2. Procedimiento seguro para configurar y probar Logibot en Staging (sin crear envíos)

1. En **`/admin/logistics` → `Flex (Proveedores)`**, mantener seleccionado **`Soy Delivery`** como proveedor activo (no activar Logibot aún).
2. En la sección **Configuración Logibot (API Public v1)**:
   - Ingresar **Store ID**, **API Key** (Bearer real) y **Logistics ID** (solo si la tienda tiene más de una logística asignada).
   - Pulsar **`Guardar / Rotar Credenciales`** (se cifra con `SHIPPING_ENCRYPTION_KEY` en `flex_provider_credentials` y solo se devuelve `••••••••last4`).
3. Pulsar **`Probar conexión (GET /barrios)`**:
   - Ejecuta exclusivamente `GET https://envios.logibot.net/api/public/v1/barrios` (no crea envíos).
   - Si responde `HTTP 200` + `ok: true`, queda habilitada la clasificación **`LIVE_CONNECTION_VERIFIED`**.
4. Pulsar **`Sincronizar barrios`**:
   - Persiste el catálogo en `logibot_barrios_cache` con fecha de sincronización, normalización e identificación de ambigüedades.
5. Comparar cobertura contra zonas SoyDelivery y completar la matriz comercial antes de autorizar cualquier despacho.

---

## 3. Matriz de configuración comercial pendiente (completar tras `GET /barrios`)

| Parámetro | Valor inicial Staging | Pendiente de confirmación con Logibot |
| :--- | :--- | :--- |
| `serviceType` | `ESTANDAR` | Confirmar diferencias operativas entre `ESTANDAR` y `EXPRESS` |
| `packageSize` | `S` | Confirmar dimensiones y pesos máximos para `S`, `M`, `L`, `XL`, `XXL` |
| Tarifas (`near` / `medium` / `far`) | `169` / `200` / `290` UYU | Confirmar cuadro tarifario comercial vigente |
| Horarios de corte (`L–V` / `Sáb`) | `15:00` / `13:00` (`America/Montevideo`) | Confirmar corte de retiro y si aplica entrega en el día |
| Cobertura por barrio | Pendiente de `sync_barrios` | Comparar barrios cubiertos vs SoyDelivery y resolver homónimos |

---

## 4. Vista previa requerida antes de autorizar un despacho controlado (FASE 5)

> **ADVERTENCIA:** Enviar `POST /shipments` a una cuenta logística real puede generar un envío físico y costos, incluso si se invoca desde Staging. **No ejecutar sin autorización expresa.** No utilizar `COL-20261215-0002-A`.

Campos a confirmar antes de autorizar el único despacho controlado:
- **Entorno:** Staging (`csnudufkpfzveoonjumy`)
- **Cuenta logística:** `LOGIBOT_STORE_ID` / `LOGIBOT_LOGISTICS_ID` (real configurado en Admin)
- **Proveedor:** `logibot`
- **Identificador interno / `externalId`:** `collectibles-suborder-<UUID-prueba-staging>`
- **Destinatario / Dirección / Barrio / Teléfono:** `<datos de prueba autorizados>`
- **Tamaño / Servicio / COD:** `<packageSize>` / `<serviceType>` / `cashOnDelivery: false`

---

## 5. Inventario para futuro Release a Producción (FASE 9 y 10 — NO EJECUTADO)

- **Estado de `origin/main`:** `9673c063` (sin commits posteriores ni conflictos).
- **Migraciones SQL (aditivas, orden cronológico `202712*` compatible con `20271119000100` en `cobtsgkwcftvexaarwmo`):**
  1. `supabase/migrations/20271216000000_flex_multiprovider_logibot.sql`
  2. `supabase/migrations/20271216010000_revoke_anon_rate_limit_rpc.sql`
  - Garantiza `flex_active_provider = 'soydelivery'`, `shipping_logibot_enabled = 'false'`, `logibot` inactivo en `shipping_providers`, y preservación total de cuentas BYOC y envíos históricos.
- **Edge Functions afectadas (desplegar en Producción solo tras autorización):**
  - `logibot-admin` *(nueva)*
  - `create-order` *(usa `_shared/flex-core.ts`, `_shared/logibot.ts`)*
  - `shipping-worker` *(usa `_shared/adapters/shipping-adapter.ts`, `_shared/logibot.ts`, `_shared/flex-core.ts`)*
  - `soydelivery-sync` *(bloqueo de cruce contra envíos `logibot`)*
  - `order-execution-worker` *(usa `_shared/order-payments.ts`)*
- **Secretos:** `SHIPPING_ENCRYPTION_KEY` ya existe en Producción (`cobtsgkwcftvexaarwmo`) con clave independiente de Staging.
- **Rollback administrativo inmediato:** En `/admin/logistics` → `Flex (Proveedores)`, seleccionar **`Soy Delivery`** (o **`Ninguno`**) y guardar (sin deploy ni pérdida de etiquetas PDF históricas de Logibot).
