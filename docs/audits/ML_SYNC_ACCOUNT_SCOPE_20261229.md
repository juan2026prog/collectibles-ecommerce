# ML Sync V2 — aislamiento de cuentas (29/12/2026)
## Evidencia de producción (solo lectura)
- COLLECTIBLESUY (seller 63700367): 573 raw, 272 vínculos, 286 sin importar (128 nuevos, 157 listos, 1 revisión), 15 ignorados.
- FIGURESMASTER: 1082 raw, 107 vínculos. MANDRAGORASPELLUYMANDRAGORAS: 31 raw, 0 vínculos. Ambas requieren reconexión.
- 0 diferencias entre seller_id de índice y payload cuando el payload incluye vendedor; 219 históricos propios no incluyen seller_id en el payload y todos están vinculados. No prueban contaminación ni se alteraron.
- 0 discrepancias de propietario en vínculos comprobados contra raw y products; 379 vínculos UYU coinciden con la moneda del raw.
- 26 raw propios USD (42–654); dos raw USD de FIGURESMASTER. 112 grupos SKU propios (234 publicaciones); no equivalen necesariamente a duplicados de producto. La UI señala SKU compartido dentro de la cuenta, sin consolidar ni borrar.
## Correcciones
- Generación y secuencia de solicitudes en la UI para descartar resultados de otra cuenta, incluso A→B→A. Limpieza de selección, paginación, actividad y configuración; cuenta y moneda explícitas. Sin caché HTTP. Reconexión de vendor desde su panel.
- Handler V2 exige cuenta autorizada, filtra operaciones de lectura y escritura, mapeos y actividad; rechaza selección mixta, verifica destino y titularidad de oferta/variante, y restringe reversión al seller seleccionado. Reglas automáticas de precio sólo en UYU; precio web manual en UYU para monedas extranjeras. Conserva moneda al registrar vínculos y al leer ML.
- Recuperación histórica se etiqueta como global de admin (no es una operación de la cuenta); no se ejecutó.
## Validación
- npm run build (typecheck + Vite): OK, advertencias existentes de tamaño y Browserslist.
- 19 pruebas Vitest en 4 archivos: OK, incluyendo cambio rápido de cuenta, autorización vendor, selecciones mixtas, moneda, historial y mapeos.
- La Edge Function mercadolibre-sync se desplegó en producción v143, preservando el entrypoint y sus controles de autenticación y worker.
- Staging no contiene el RPC V2 update_ml_account_settings; no es un entorno equivalente. No se hicieron llamadas de importación, escritura de precio o stock contra Mercado Libre.
## Pendiente de aprobación de migración
La auditoría detectó acceso directo a la vista de cuentas seguras y permisos anon para el RPC de configuración. La migración de control de permisos y RLS se solicitó, pero la confirmación caducó y no fue aplicada. SQL preparado en ML_SYNC_ACCOUNT_SCOPE_PENDING.sql (fuera del directorio automático de migraciones a propósito). Antes de aprobar, revisar dependencias externas de la vista. La corrección del frontend y de la Edge Function no depende de dicha migración.
