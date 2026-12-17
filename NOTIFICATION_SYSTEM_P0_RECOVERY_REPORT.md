# Notification System P0 Recovery — 2026-12-17
Status: PARTIAL / NO-GO production.
## Confirmed root causes
- Production enqueue_notification_event explicitly inserts pending; notification_outbox_status_check excludes pending; production claim RPC only selects queued/retrying. The orders trigger catches exceptions. All 83 recent approved non-test orders lack an admin order_paid sent/delivered record; this is not proof of external non-delivery or eligibility for every channel.
- All 83 approved orders in the examined window have payment_processed_at populated (79 provider null / paid, 4 mercadopago / confirmed). Do not loosen payment certification.
- GitHub dispatcher order_paid admin branch sends in-app, email and push, but contains no WhatsApp dispatch; credential checks alone are insufficient. Deployed bundle parity not certified.
- Staging schema is older: status defaults pending, lacks production status check and claim RPC/locking fields and notification sweeper cron. Do not certify full parity.
## Implemented
Migration 20261217211353_p0_notification_enqueue_queued.sql applied to staging, commit a9d311631e7b3bafac78bb4934ee4af78d8ffaf3. Existing service_role/postgres execute ACL preserved. No production writes.
Regression test supabase/tests/p0_notification_enqueue_contract.sql, commit 634a529d1a950e0a88f94a64ad1d5ed564e6138c.
## Executed tests
Staging SQL: enqueue order_paid with synthetic payload, queued status, repeated key same UUID, one row only, original payload preserved, rollback removes fixture: PASS.
Staging SQL: temporary production-equivalent CHECK NOT VALID rejects pending; corrected enqueue accepts queued; rollback removes row and constraint: PASS.
## Pending
WhatsApp integration requires approved provider template, sender and credential verification; no API token/phone ID rows in site_settings (environment secrets not verified). No provider sends performed. Resend and OneSignal receipt tests outstanding. All payment paths, ML, E2E, dispatcher bundle comparison, staging parity, build and CI outstanding. No historical resend. Review own_only filtering. Cron succeeded does not certify HTTP or provider success.
## Release and rollback
Do not merge or deploy until authorized and gates satisfied. Migration changes only enqueue function. Preserve prior function definition for rollback, but reverting to pending on production reintroduces failure; prefer forward fix compatible with queued contract. Staging migration rollback would restore prior definition (pending), no historical event changes. Reconcile missed sales read-only and obtain approval before any replay. No production ready claim.
