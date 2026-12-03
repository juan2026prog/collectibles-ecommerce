# COLLECTIBLES 2026 — AUDITORÍA DE LOGÍSTICA INTERNACIONAL, DEBLEX, SOURCING Y ADMINISTRACIÓN

**Fecha:** 2026-12-02  
**Alcance:** Fases 2, 3, 4, 5, 6 y 8 (Preservación SkyPostal/MBE, Auditoría Deblex Argentina, 4 Circuitos Internacionales, Sourcing Intelligence, FedEx/Recepción y Administración Logística).  
**Restricción cumplida:** Auditoría sin habilitar mercados nuevos, sin activar producción internacional y sin contratar servicios reales.

---

## 1. Matriz Completa por País, Circuito y Transportista

| Mercado / País | `market_status` | `checkout_enabled` | `logistics_mode` | Transportista / Courier | Estado del Circuito |
| :--- | :---: | :---: | :--- | :--- | :---: |
| **Uruguay (`UY`)** | `LIVE` | `true` | `IMPORT_HUB` (`FULL_COMMERCE`) | DAC, SoyDelivery, Distrilogic, Pickup, Manual; Intl vía casilla Miami (Urubox/USX/PuntoMio) | `VERIFIED` |
| **Argentina (`AR`)** | `DISABLED` | `false` | `IMPORT_HUB` (`INTERNATIONAL_ONLY`) | Deblex (en rama `feat/argentina-deblex-block2`) / MBE (`mbe-logistics` en `main`) | `RESTRICTED` |
| **Chile (`CL`)** | `PREVIEW` | `false` | `SKYPOSTAL` (`INTERNATIONAL_ONLY`) | SkyPostal (sandbox/preview) | `PREVIEW` |
| **Perú (`PE`)** | `PREVIEW` | `false` | `SKYPOSTAL` (`INTERNATIONAL_ONLY`) | SkyPostal (sandbox/preview) | `PREVIEW` |
| **Colombia (`CO`)** | `PREVIEW` | `false` | `SKYPOSTAL` (`INTERNATIONAL_ONLY`) | SkyPostal (sandbox/preview) | `PREVIEW` |
| **Ecuador (`EC`)** | `PREVIEW` | `false` | `SKYPOSTAL` (`INTERNATIONAL_ONLY`) | SkyPostal (sandbox/preview) | `PREVIEW` |
| **Brasil (`BR`)** | `DISABLED` | `false` | `SKYPOSTAL` (`INTERNATIONAL_ONLY`) | SkyPostal (deshabilitado) | `RESTRICTED` |
| **México (`MX`)** | `DISABLED` | `false` | `SKYPOSTAL` (`INTERNATIONAL_ONLY`) | SkyPostal (deshabilitado) | `RESTRICTED` |

> **Verificación Zero-Trust (`create-order/index.ts:1520-1542`):** Cualquier orden con país distinto de Uruguay es rechazada en servidor a menos que `international_markets.market_status === 'LIVE' && checkout_enabled === true`.

---

## 2. Fase 2 — Preservación de SkyPostal y MBE

- **SkyPostal (`supabase/functions/_shared/adapters/skypostal-adapter.ts`, `frontend/src/lib/skypostal/skypostalPricing.ts`):**
  - Estado: `SANDBOX` / `PREVIEW`. `SkyPostalAdapter` opera con `isDryRun: isPreview || creds?.isSandbox !== false`.
  - Posee motor de peso real/dimensional, bandas de combustible (`skypostal-fuel-engine.ts`), compliance (`skypostal-compliance-engine.ts`), manifiestos (`skypostal_manifests`), logs inmutables (`skypostal_audit_logs`) y snapshots financieros (`skypostal_financial_snapshots`).
  - Todas las restricciones por país (`CL`, `PE`, `CO`, `EC` en `PREVIEW`; `BR`, `MX` en `DISABLED`) permanecen intactas.
- **MBE Argentina (`supabase/functions/mbe-logistics/index.ts`, `frontend/src/lib/mbeLogisticsUtils.ts`):**
  - Estado: `RESTRICTED` (solo operativo si `AR` estuviera `LIVE`).
  - `mbe-logistics` genera planilla Excel (`.xlsx`) validada con verificación Luhn/anti-tarjeta y envío por Resend, protegido por `Service Role`, `is_admin` o bypass de desarrollo.

---

## 3. Fase 3 — Auditoría Exhaustiva de Deblex Argentina

### Ubicación en el Repositorio
- **Rama `main` (actual):** Los módulos de Deblex **no están mergeados en `main`**. En `main` solo existe la referencia de bloqueo en `marketEngine.ts:34` (`"En espera de certificación Deblex"`) y la migración `20261015000000_multicountry_block1_reconciliation.sql`.
- **Rama `feat/argentina-deblex-block2` (y `fix/p2-p3-p4-production-readiness`):** Contiene la implementación completa de Block 2 Argentina + Deblex.

### Verificación de Reglas, Campos y Operativa (en `feat/argentina-deblex-block2`)

| Requerimiento Auditado | Evidencia en `feat/argentina-deblex-block2` | Estado |
| :--- | :--- | :---: |
| **Flete internacional USD 19/kg** | `pricingEngine.ts:24` (`international_freight_usd_per_kg: 19.0`) y `20261015070000_argentina_deblex_block2_core.sql:40` | `VERIFIED` *(en rama)* |
| **Logistic Pack por zona** | `pricingEngine.ts:25-27`: **CABA USD 20.00**, **AMBA USD 34.00**, **Interior USD 43.00** (cobrado 1 sola vez por envío/consolidación). *Nota: CABA es USD 20 y AMBA USD 34.* | `VERIFIED` *(en rama)* |
| **Casilla única en Miami** | `suiteConfig.ts:19-30`: `Juan Castillo Deblex`, `2301 NW 107th AVE, Ste #102 DAR101334, Doral, FL 33172-2177` | `VERIFIED` *(en rama)* |
| **Código interno consolidación** | `20261016140000_deblex_official_consolidation_and_editing.sql:19-33`: `generate_deblex_consolidation_code()` genera formato `^CS[0-9]{9}AR$` (`CS#########AR`) | `VERIFIED` *(en rama)* |
| **Asociación, consolidación y edición** | `DeblexPortal.tsx`, `MyPackagesTab.tsx`, `20261016140000`: consolidación atómica de múltiples trackings, deshacer/rehacer/editar y `argentina_consolidation_history` | `VERIFIED` *(en rama)* |
| **Portal privado no indexado** | `App.tsx:263-264` ruta aislada `/deblex` (`DeblexEntryPage.tsx`, `DeblexAuth.tsx`) con roles `deblex_admin` / `deblex_operator` en `deblex_portal_users` | `VERIFIED` *(en rama)* |
| **Exportación para Deblex** | `excelExporter.ts` (`.xlsx` `Manifiesto_Deblex`) y exportación CSV en `DeblexPortal.tsx:247` | `VERIFIED` *(en rama)* |
| **Campos obligatorios** | `customer_argentina_profiles` (Nombre, Apellido, CUIT/CUIL/CDI, Domicilio argentino) + `argentina_packages` (Tracking, FOB, Producto) + `argentina_package_documents` (Facturas) | `VERIFIED` *(en rama)* |
| **Estados del circuito** | `argentina_packages.package_status` cubre los 4 hitos (`EN_TRANSITO_A_MIAMI`, `RECIBIDO_EN_DEPOSITO`, `EN_TRANSITO`, `ENTREGADO`, además de estados intermedios de consolidación/aduana) | `VERIFIED` *(en rama)* |
| **Operativa sin API Deblex** | 100% operativa manual/semiautomática vía portal `/deblex` + manifiestos Excel/CSV | `VERIFIED` *(en rama)* |

---

## 4. Fase 4 — Auditoría de los 4 Circuitos Internacionales

| Circuito | Origen → Destino | Transportista / Courier | Motor de Tarifas y Peso | Aduana / Impuestos | Tracking y Notificaciones | Estado Real |
| :--- | :--- | :--- | :--- | :--- | :--- | :---: |
| **A. Distribución Nacional UY** | UY → UY | DAC, SoyDelivery, Distrilogic, UES (inactivo), Correo UY, Pickup, Manual | Zonal SoyDelivery (`$169/$200/$290/$350`), SOAP DAC, REST Distrilogic, umbral `$4.000` | IVA/impuestos locales incluidos | `shipments`, `shipment_events`, `get-order-status`, WhatsApp/Email | `VERIFIED` |
| **B. Importación para Compradores** | US (Amazon/eBay/BestBuy vía Zinc) → Casilla Miami (UY) / Suite Central (AR) / SkyPostal | Leg 1: Retailers US (UPS/USPS/FedEx). Leg 2: Courier del comprador (UY), SkyPostal (`PREVIEW`), Deblex (rama `AR`) | UY: `$0` en checkout (`international_courier_direct`) + estimación Urubox/PuntoMio/MBE. SkyPostal: peso real/dim + fuel. Deblex: `19 USD/kg` + Pack | UY: Franquicia 3x USD 200. AR: Modalidad A (FOB <= USD 400, 50kg, 5/año) | `zinc-sync-order-tracking` (Leg 1) + `SkyPostalAdapter` / `DeblexPortal` (Leg 2) | `PARTIALLY_VERIFIED` *(solo UY `LIVE`)* |
| **C. Exportación desde UY** | UY (Collectibles / Vendors opt-in) → AR / otros países | MBE (`mbe-logistics`) si `AR` estuviera `LIVE` | Peso real + volumétrico `(L*W*H)/5000`, `mbe_pak` vs `mbe_caja`, opt-in `vendors.ships_to_argentina` | Declaración destinatario DNI/CUIT + consentimiento logístico | Excel + Email a MBE (`mbe-logistics`) | `RESTRICTED` |
| **D. Abastecimiento Propio Collectibles** | Proveedores locales / internacionales → Depósito Collectibles | No implementado | No implementado | No implementado | No implementado | `NOT_IMPLEMENTED` |

---

## 5. Fase 5 — Integración con Sourcing Intelligence

- **Separación de Disponibilidad:**
  - **Disponibilidad de Producto / Sourcing:** Gestionada por `zinc-live-check-before-payment` y servicios en `frontend/src/services/sourcing/` (Amazon, Zinc, eBay, BestBuy) para validar stock, precio y variante en origen.
  - **Disponibilidad Comercial:** Controlada por `international_markets` (`market_status`, `public_enabled`) y `vendors.status` / `vendors.ships_to_argentina`.
  - **Disponibilidad Logística:** Validada en servidor por `create-order/index.ts:1520-1629` (bloqueo de países no `LIVE`, bloqueo de vendors sin opt-in a Argentina, cálculo de peso/dimensiones desde DB).
- **Conclusión:** El sistema **no permite** completar compras en países sin circuito logístico autorizado (`checkout_enabled = false` y rechazo en `create-order`).

---

## 6. Fase 6 — Investigación FedEx y Recepción de Mercadería

- **Historial Git de FedEx:** `git log --all -S "fedex"` devolvió **0 commits**. Nunca existió una integración directa con FedEx.
- **Seguimiento Indirecto:** `zinc-sync-order-tracking/index.ts` consulta `https://api.zinc.com/orders/{id}` y guarda `carrier` (ej. FedEx/UPS/Amazon) y `tracking_number` en `international_order_items` únicamente para seguimiento Leg 1 hacia la casilla en Miami.
- **Brecha de Recepción Física (`NOT_IMPLEMENTED`):** No existe módulo de recepción física en depósito, órdenes de compra (PO), recepción parcial/completa ni ingreso automático de inventario (`stock`) al arribo de paquetes.

---

## 7. Fase 8 — Administración Logística

- **Paneles existentes:**
  - `AdminLogistics.tsx`: Torre de control nacional (DAC, SoyDelivery, UES, Correo, cola `shipping_queue`, monitores `shipping_monitor`, SLA).
  - `AdminLogisticsConnections.tsx`: Supervisión de conexiones BYOC (`vendor_shipping_connections`).
  - `AdminLogisticsLabels.tsx`: Gestión y regeneración de etiquetas PDF / packing slips.
  - `AdminInternationalMarkets.tsx` / `AdminInternationalMarketPreview.tsx` / `AdminInternationalProducts.tsx` / `AdminInternationalSync.tsx` / `AdminImportHub.tsx`: Gestión de mercados internacionales, catálogo Zinc y cupos.
  - En rama `feat/argentina-deblex-block2`: `AdminArgentinaLogistics.tsx`, `ArgentinaFinancialDashboard.tsx` y portal `/deblex`.
- **Funciones desconectadas o faltantes:**
  - `logistics_rules` (`evaluateLogisticsRules`) no está conectada a `create-order` ni a `shipping-worker`.
  - No existe panel de **Recepción de Mercadería / Ingreso de Stock**.
  - En `main`, no hay gestión unificada de Deblex porque reside en `feat/argentina-deblex-block2`.
