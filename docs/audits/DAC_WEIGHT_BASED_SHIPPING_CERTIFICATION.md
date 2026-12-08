# COLLECTIBLES 2026 — CERTIFICACIÓN INTEGRAL DE ENVÍOS DAC POR PESO

**Fecha:** 2026-12-08  
**Rama:** `fix/dac-weight-based-shipping` (Base: `main`)  
**Estado Final:** **GO CONDICIONADO A DESPLIEGUE CONTROLADO EN STAGING / PRODUCCIÓN** (código, motor de paquetes, aislamiento de sesiones, pruebas reales de cotización y pruebas automatizadas aprobadas; pendiente únicamente aplicar migración SQL y deploy de Edge Functions bajo autorización).

---

## 1. Diagnóstico inicial

Se auditaron los 4 defectos críticos reportados en la integración DAC de Collectibles y sus vendedores:

1. **DAC-001 (Tipo de paquete fijo):** `supabase/functions/dac-get-cost/index.ts` enviaba `Detalle_Paquetes: JSON.stringify([{ Cantidad: Number(packages), Tipo: 1 }])`, y tanto `Checkout.tsx` como `create-order/index.ts` hardcodeaban `package_quantity: 1, package_type: 1`. En consecuencia, DAC cotizaba siempre como un paquete de 1 kg sin importar el peso ni la cantidad de productos.
2. **DAC-002 (Inversión de modalidades):** `shipping_providers.settings` en Producción (`cobtsgkwcftvexaarwmo`) tenía configurado `{"entrega_agencia": 2, "entrega_domicilio": 1}`, y los fallbacks en `dac-get-cost/index.ts` y `shipping-adapter.ts` repetían esa misma inversión (`domicilio = 1, agencia = 2`). Esto contradecía la documentación oficial V9 (p. 12) y el método `wsTipodeEntrega`.
3. **DAC-003 (Generación de guía por peso):** En `supabase/functions/_shared/dac-client.ts`, la función `wsInGuiaPeso` invocaba `wsInGuia_Nuevo` pasando `<Detalle_Paquetes>${input.paquetesAmpara}</Detalle_Paquetes>` (un entero suelto en lugar del JSON `[{"Cantidad": ..., "Peso": ...}]` documentado en V9 pp. 22–23).
4. **DAC-004 (Sesiones multivendedor):** `dac-get-cost`, `DACAdapter`, `dac-get-label` y `dac-track-shipment` consultaban `public.dac_sessions` sin filtrar por cuenta ni vendedor (`limit(1)` global), permitiendo que una cuenta BYOC reutilizara la sesión de Collectibles u otro vendedor. Adicionalmente, `dac-get-cost` y `dac-create-shipment` hacían fallback silencioso a la cuenta de Collectibles cuando fallaba el descifrado BYOC, y `create-order/index.ts` omitía enviar `vendor_id` al invocar `dac-get-cost`.

---

## 2. Documentación oficial utilizada

- `ws encomiendas por peso V9 .pdf` (pp. 1–23: `wsLogin`, `wsRastreoGuia`, `wsObtieneGuiasCliente`, `wsOficina`, `wsArticulo`, `wsTipodeEntrega`, `wsTipodeGuia`, `wsGetPegote`, `wsCancelaGuia`, `wsInGuia_Levante`, `wsInGuia_peso`).
- `webhook_ejemplo.txt` y `webhook_image_2021_01_20T22_37_59_886Z.webp` (estructura de actualización de estados de guía).
- `ejemplos_levante.txt` (ejemplos de webhook de recolección).
- `webhook_dac_response.php` (formato de respuesta esperado por DAC: `{"result":0,"Fecha":...}`).
- WSDL en vivo de Producción:
  - `https://altis-ws.grupoagencia.com:444/GAgencia/GAgencia.asmx?WSDL`
  - `https://altis-ws.grupoagencia.com:444/JAgencia/JAgencia.asmx?WSDL`
  *(Nota: los endpoints `GAgenciaQA`/`JAgenciaQA` devolvieron HTTP 404 al consultar su WSDL).*

---

## 3. Método de cotización confirmado

- **Método:** `wsObtieneCosto_Nuevo` sobre JSON (`https://altis-ws.grupoagencia.com:444/JAgencia/JAgencia.asmx/wsObtieneCosto_Nuevo`).
- **Comportamiento verificado:** Admite directamente el campo `Peso` dentro de `Detalle_Paquetes` (ej. `[{"Cantidad": 1, "Peso": 10}]`) y devuelve el importe real según la escala de peso y destino en el campo `Total_Guia` (UYU).
- **Evidencia:** Para un mismo destino (Salto, `k_oficina = 602`, domicilio `Entrega = 2`), `Tipo: 1` y `Peso: 1` devolvieron `$310`, mientras que `Peso: 5` devolvió `$420`, `Peso: 10` devolvió `$470`, `Peso: 20` devolvió `$615` y `Peso: 25` devolvió `$725`.

---

## 4. Estructura de payload validada

Payload JSON validado para `wsObtieneCosto_Nuevo`:

```json
{
  "ID_Sesion": "<session_id_aislado>",
  "K_Tipo_Guia": 4,
  "K_Tipo_Envio": 1,
  "K_Cliente_Remitente": 365928,
  "K_Cliente_Destinatario": 5,
  "Direccion_Destinatario": "Calle Uruguay 500, Salto",
  "K_Oficina_Destino": 602,
  "Entrega": 2,
  "Paquetes_Ampara": 1,
  "Detalle_Paquetes": "[{\"Cantidad\":1,\"Peso\":10}]",
  "esRecoleccion": 0,
  "usaBolsa": 0
}
```

Para generación de guía (`wsInGuia_peso` / `wsInGuia_Nuevo`):
- `Detalle_Paquetes`: `[{"Cantidad": 1, "Peso": 10}]`
- `F_Recoleccion` y `K_Domicilio_Recoleccion`: opcionales vacíos cuando no se solicita recolección inmediata.
- Fallback seguro a `wsInGuia_Nuevo` con el mismo `Detalle_Paquetes` JSON si el endpoint SOAP responde que no reconoce la `SOAPAction` `wsInGuia_peso` (observado en el WSDL público de `GAgencia.asmx`).

---

## 5. Códigos oficiales de paquetes (`wsArticulo`)

Se consultó `wsArticulo` (`K_Articulo: 0`) obteniendo **160 artículos** en el catálogo de DAC (pallets, aberturas, cubiertas agro, aires acondicionados, etc.). Sin embargo, para encomiendas estándar por peso (`K_Tipo_Envio = 1`), `wsObtieneCosto_Nuevo` y `wsInGuia_peso` operan directamente con `{"Cantidad": N, "Peso": Kg}` sin requerir códigos `Tipo` del catálogo.

---

## 6. Reglas de peso y dimensiones verificadas

1. **Unidades:** DAC opera en **kilogramos enteros** en `wsObtieneCosto_Nuevo`. Pruebas reales demostraron que `Peso: 0.5` y `Peso: 1.5` devolvieron `$310` (tarifa de 1 kg en Salto domicilio), mientras `Peso: 2` devolvió `$350`. Por ello, el motor `dac-package-engine.ts` redondea hacia arriba (`Math.max(1, Math.ceil(peso))`) cada bulto físico para evitar subcotizaciones frente a la facturación real de DAC.
2. **Consolidación y límite por bulto:** Los artículos físicos de un mismo vendedor se consolidan en un paquete físico único hasta `25 kg` (`maxPackageWeightKg = 25`, correspondiente al escalón máximo estándar de 25 kg probado). Si el peso total supera 25 kg, se divide en `ceil(totalWeightKg / 25)` paquetes físicos.
3. **Diferencia multipaquete confirmada:** En Salto (`Entrega = 2`), `[{"Cantidad": 2, "Peso": 5}]` con `Paquetes_Ampara = 2` cotizó **$770** (`2 × $350 + $70` de entrega), mientras que consolidado en 1 paquete `[{"Cantidad": 1, "Peso": 10}]` cotizó **$470**.
4. **Peso volumétrico:** Ni la documentación V9 ni el WSDL de `wsObtieneCosto_Nuevo` reciben dimensiones ni definen divisor volumétrico para esta modalidad contractual. No se inventó ningún divisor volumétrico; las dimensiones (`products.dimensions`) se parsean y registran como metadato sin alterar arbitrariamente el peso real.
5. **Falta de peso:** Si un producto físico carece de `weight_kg` y no existe `fallback_weight_kg` configurado explícitamente en `shipping_providers.settings`, `dac-get-cost` falla cerrado (`MISSING_PRODUCT_WEIGHT`) para no cobrar un importe arbitrario.

---

## 7. Códigos de entrega confirmados (`wsTipodeEntrega`)

Consulta real vía SOAP a `https://altis-ws.grupoagencia.com:444/GAgencia/GAgencia.asmx` (`wsTipodeEntrega`):
- `K_Tipo_Entrega = 1` → **`Retiro en agencia`**
- `K_Tipo_Entrega = 2` → **`Entrega en domicilio`**

Confirmado también por diferencia tarifaria: `Entrega = 2` añade exactamente **+$70 UYU** de reparto domiciliario respecto a `Entrega = 1` en todos los destinos y pesos probados.

Se corrigió en código (`resolveDacDeliveryCodes`) normalizando automáticamente el par invertido heredado `{ entrega_domicilio: 1, entrega_agencia: 2 }` y se incluyó el `UPDATE` en la migración SQL.

---

## 8. Archivos modificados

- `supabase/functions/_shared/dac-package-engine.ts` *(nuevo)*: Motor centralizado de normalización de peso/dimensiones, consolidación física de bultos y resolución autoritativa desde `products`.
- `supabase/functions/_shared/dac-client.ts`: `resolveDacDeliveryCodes`, `buildDacAccountKey`, `getOrCreateDacSession` con aislamiento estricto por cuenta, y `wsInGuiaPeso` con `Detalle_Paquetes` JSON `[{"Cantidad": ..., "Peso": ...}]` y soporte `wsInGuia_peso`.
- `supabase/functions/dac-get-cost/index.ts`: Integración con `dac-package-engine.ts`, aislamiento de sesiones (`DAC-004`), eliminación de fallback silencioso en BYOC, códigos oficiales `1/2`, y retry automático ante sesión vencida.
- `supabase/functions/_shared/adapters/shipping-adapter.ts`: Actualización de `DACAdapter` (`createShipment` y `checkExistingShipment`) para usar `getOrCreateDacSession`, `resolveDacDeliveryCodes` y `buildPhysicalPackages`.
- `supabase/functions/dac-create-shipment/index.ts`: Uso del mismo motor de peso/paquetes y bloqueo estricto ante fallo BYOC.
- `supabase/functions/dac-get-label/index.ts`: Aislamiento de sesión y soporte BYOC/`shipping_providers`.
- `supabase/functions/dac-track-shipment/index.ts`: Aislamiento de sesión y soporte BYOC/`shipping_providers`.
- `supabase/functions/create-order/index.ts`: Envío de `vendor_id` y `items` reales a `dac-get-cost` (eliminando `package_quantity: 1, package_type: 1` hardcodeado).
- `frontend/src/pages/Checkout.tsx`: Eliminación de `package_quantity: 1, package_type: 1` hardcodeado al invocar `dac-get-cost`.
- `frontend/src/tests/dac_weight_based_shipping.test.ts` *(nuevo)*: Suite Vitest de certificación (10 tests).
- `supabase/migrations/20261218000000_dac_weight_based_and_session_isolation.sql` *(nuevo)*: Migración para `dac_sessions` (`account_key`, `vendor_id`) y corrección de `shipping_providers.settings`.

---

## 9. Migraciones necesarias

Archivo: `supabase/migrations/20261218000000_dac_weight_based_and_session_isolation.sql`
1. Agrega columnas `account_key text` y `vendor_id uuid` + índice `idx_dac_sessions_account_key_expires` en `public.dac_sessions`.
2. Corrige `public.shipping_providers` (`code = 'dac'`) estableciendo `{"entrega_agencia": 1, "entrega_domicilio": 2}`.

*(Nota: El código implementado incluye compatibilidad regresiva segura si se ejecuta antes de aplicar la migración).*

---

## 10. Resultados reales de DAC por peso, destino y modalidad

Cotizaciones reales no mutantes ejecutadas contra `JAgencia.asmx/wsObtieneCosto_Nuevo` (origen Montevideo, cuenta Collectibles `K_Cliente = 365928`, `K_Tipo_Guia = 4`, `K_Tipo_Envio = 1`):

### Matriz completa (importes en UYU)

| Peso | Montevideo (`k=131`) Agencia (`1`) | Montevideo (`k=131`) Domicilio (`2`) | Salto (`k=602`) Agencia (`1`) | Salto (`k=602`) Domicilio (`2`) | Maldonado (`k=708`) Agencia (`1`) | Maldonado (`k=708`) Domicilio (`2`) |
|---|---|---|---|---|---|---|
| **1 kg** | $187 | $257 | $240 | $310 | $240 | $310 |
| **2 kg** | $220 | $290 | $280 | $350 | $280 | $350 |
| **5 kg** | $235 | $305 | $350 | $420 | $350 | $420 |
| **10 kg** | $285 | $355 | $400 | $470 | $400 | $470 |
| **20 kg** | $381 | $451 | $545 | $615 | $545 | $615 |
| **25 kg** | $381 | $451 | $655 | $725 | $655 | $725 |
| *Legacy `Tipo: 1`* | *$187* | *$257* | *$240* | *$310* | *$240* | *$310* |

### Casos prioritarios solicitados por el propietario

- **Salto, ciudad de Salto (`k_oficina = 602`), paquete de 10 kg:**
  - Retiro en agencia (`Entrega = 1`): **$400 UYU**
  - Entrega a domicilio (`Entrega = 2`): **$470 UYU**
- **Maldonado, ciudad de Maldonado (`k_oficina = 708`), paquete de 5 kg:**
  - Retiro en agencia (`Entrega = 1`): **$350 UYU**
  - Entrega a domicilio (`Entrega = 2`): **$420 UYU**

---

## 11. Resultados multivendedor y política comercial confirmada

- **Política comercial confirmada:**
  - Collectibles no dispone de tarifas preferenciales; las cotizaciones obtenidas corresponden a las tarifas generales de la cuenta DAC de la plataforma.
  - Todos los vendedores utilizan inicialmente la cuenta DAC de la plataforma (`allow_byoc: false` por defecto en `shipping_providers.settings`), sin recargos adicionales ni tarifas diferenciadas por vendedor.
  - La infraestructura BYOC se mantiene intacta y aislada para futuras incorporaciones cuando `allow_byoc: true`.
  - Cada vendedor mantiene su cálculo independiente de paquetes, pesos y costos, así como su origen/remitente (`D_Cliente_Remitente`, `Telefono_Remitente`, `kOficinaOrigen` y observaciones) al generar la guía.
  - Imputación de costos logísticos en [dac-create-shipment/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/dac-create-shipment/index.ts): `shipping_provider_cost = shipping_charged_to_customer` y `shipping_margin = 0` (eliminando el antiguo `0.90` asumido), registrando `vendor_id` en `shipments`.
- **Producción (`cobtsgkwcftvexaarwmo`) y Staging (`csnudufkpfzveoonjumy`):** Se consultó `vendor_shipping_connections WHERE provider = 'dac'` y actualmente existen **0 cuentas BYOC reales** configuradas en ambas bases.
- **Certificación conjunta en Staging (`csnudufkpfzveoonjumy`):**
  - Integración de `feat/checkout-dynamic-shipping-flex-dac` + `fix/dac-weight-based-shipping`.
  - Migración aplicada en Staging (`dac_weight_based_and_session_isolation`) y 5 Edge Functions desplegadas (`dac-get-cost`, `dac-create-shipment`, `dac-get-label`, `dac-track-shipment`, `create-order`).
  - Pruebas en vivo sobre `https://csnudufkpfzveoonjumy.supabase.co/functions/v1/dac-get-cost`:
    - Producto físico (`0.800 kg` × 2 = `1.6 kg`, domicilio): `success: true`, `total_weight_kg: 1.6`, `paquetes_ampara: 1`, `account_mode: "standard"`, `pricing_source: "platform_standard"`.
    - Producto físico (`0.800 kg`, agencia `800`): `success: true`, `total_weight_kg: 0.8`, `paquetes_ampara: 1`, `account_mode: "standard"`.
    - Vendedor con `allow_byoc: false`: forzado correctamente a `account_mode: "standard"`, `pricing_source: "platform_standard"`.
    - Producto sin peso: falla cerrado con `MISSING_PRODUCT_WEIGHT`.

---

## 12. Productos con datos logísticos incompletos (Producción)

Auditoría directa sobre `public.products` en Producción (`cobtsgkwcftvexaarwmo`):
- **Total de productos:** 1.577
- **Productos activos:** 1.468
- **Activos con `weight_kg > 0`:** 1.349 (91,9%)
- **Activos físicos sin peso (`weight_kg IS NULL OR <= 0`):** **119 (8,1%)**
- **Activos con `dimensions` cargadas:** 234 (15,9%)
- **Activos sin `dimensions`:** 1.234 (84,1%)

**Acción recomendada antes de activar modo estricto sin fallback:** Completar `weight_kg` en los 119 productos físicos faltantes o configurar temporalmente `fallback_weight_kg` explícito en `shipping_providers.settings` si el negocio autoriza una contingencia controlada.

---

## 13. Resultados de pruebas automatizadas

- `npx vitest run src/tests/dac_weight_based_shipping.test.ts src/tests/flex_dynamic_shipping_and_cutoff.test.ts src/tests/logistics_remediation_regression.test.ts`: **3 archivos, 21/21 tests PASSED** (10 nuevos de DAC + 6 de Flex/disponibilidad dinámica + 5 de regresión logística).
- `npm run build` (`tsc --noEmit -p tsconfig.app.json && vite build`): **exit code 0**.

---

## 14. Limitaciones pendientes

1. **Cuentas BYOC reales:** No hay credenciales DAC BYOC reales registradas en Staging ni Producción para ejecutar cotizaciones reales contra una segunda cuenta comercial DAC.
2. **Endpoints QA (`GAgenciaQA`/`JAgenciaQA`):** Devolvieron HTTP 404 al consultar el WSDL; por ello no se generaron guías mutantes reales en QA ni Producción (cumpliendo la prohibición de no generar guías reales en Producción).
3. **Peso faltante en 119 productos:** Hasta que se cargue `weight_kg` en esos 119 productos activos, si un cliente intenta comprar alguno de ellos con DAC y no hay `fallback_weight_kg` configurado, `dac-get-cost` bloqueará la cotización informando `MISSING_PRODUCT_WEIGHT`.

---

## 15. Commits realizados

*(Ver historial de la rama `fix/dac-weight-based-shipping` en el PR borrador).*

---

## 16. Procedimiento de despliegue (cuando sea autorizado)

1. Aplicar migración `supabase/migrations/20261218000000_dac_weight_based_and_session_isolation.sql` en Staging (`csnudufkpfzveoonjumy`) y luego en Producción (`cobtsgkwcftvexaarwmo`).
2. Desplegar Edge Functions modificadas: `dac-get-cost`, `dac-create-shipment`, `dac-get-label`, `dac-track-shipment`, `create-order`.
3. Mergear PR a `main` para disparar el deploy automático del frontend en Vercel.
4. Verificar en Producción una cotización de checkout hacia Salto (10 kg) y Maldonado (5 kg) confirmando `$400`/`$470` y `$350`/`$420`.

---

## 17. Procedimiento de rollback

1. Revertir el merge en `main` para restaurar el frontend anterior en Vercel.
2. Redesplegar las Edge Functions desde el commit previo de `main`.
3. Si fuera necesario revertir la configuración en BD (no recomendado porque `1/2` estaba invertido):
   - Los campos nuevos `account_key` y `vendor_id` en `dac_sessions` son nullable y compatibles con código anterior.

---

## 18. Estado final: **GO (listo para revisión y deploy controlado)**
