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
## Cierre de permisos — 30/12/2026
- Migración `20261230200152_ml_sync_account_scope_hardening` aplicada con éxito en producción y registrada en supabase_migrations.schema_migrations. SQL exacto versionado en `supabase/migrations/20261230200152_ml_sync_account_scope_hardening.sql`.
- Verificación: anon sin ejecución de get_my_ml_accounts ni update_ml_account_settings; anon y authenticated sin SELECT directo de ml_seller_accounts_safe; ambos RPC accesibles a authenticated, sujetos a autorización interna; vista security_invoker=true.
- Prueba de lectura transaccional con rollback y rol authenticated simulado: administrador ve las 3 cuentas, una propia; cada vendor probado ve 1 cuenta propia y 0 ajenas, 0 de plataforma. Sin sesión real de navegador.
- Supabase Security Advisor: 0 hallazgos críticos, chequeo completo.
- Inventario antes y después de la migración (sin escrituras comerciales): Collectibles 592 publicaciones, 28 USD; FIGURESMASTER 1082, 2 USD; Mandrágora 31, 0 USD. 0 discrepancias con seller_id de payload cuando está presente. 119 grupos SKU propios repetidos (248 publicaciones); FIGURESMASTER 41 (179). No se consideran automáticamente duplicados ni se mezclan tiendas.
- Vercel: commit 86ef7a461ec16df9c6d504572bb86af1df1ed4c7 READY en producción. No se modificaron componentes frontend ni Edge Functions en este cierre; las 19 pruebas de código corresponden al commit anterior. No se ejecutaron escrituras de sincronización en Mercado Libre.
