# MLSync 2.0 — automatic traditional/catalog pairing (2026-12-31)

## Rules
- Identical policy for the platform account and vendor accounts. Match only verified seller-owned raw items; exact vendor/store/product/offer/variant ownership for an automatic link.
- Prefer traditional on creation (including zero inventory); catalog-only is primary when no verified traditional counterpart exists. Never sum quantities. Attach a late sibling to the existing product, variant and offer, promote traditional reference, leave existing prices and local inventory unchanged during the attachment. Subsequent authorized stock pulls/events use traditional.
- A pair needs an explicit ML relationship, identical catalog ID, or corroborated valid GTIN and SKU; reject contradictory known identity, ownership, editions, conditions, pack size, logistics, multiple variants and ambiguous candidates. Descriptive missing fields only are complemented when creating a product.
- No historical product merge/delete, no current price or stock updates in this migration. Already distinct product IDs never auto-merge. A candidate missing reliable evidence remains separate. Manual links to multiple variants require precise mapping.
- Pair resolution is shared by explicit publication, direct URL/ID indexing, incremental indexing, item webhooks and the staging worker. Background indexing only attaches to existing products; it does not publish new ones.
- Database operation is atomic, security invoker, service-role execute only. Activity event is seller-scoped; local product/offer/variant IDs remain stable. Existing catalog price synchronization rules are not silently transferred to a different currency or publication.

## Read-only production simulation
Snapshot: catalog-ID groups with exactly one traditional and one catalog listing, indexed data with explicit seller and item IDs. This is a preliminary deterministic compatibility simulation, not a production write or final authorization check (store ownership, reciprocal uniqueness and actual link state are rechecked at execution).

| Scope | Groups | Pass compatibility | No linked product | One publication linked | Both same product | Separate products (pass compatibility) | Not compatible |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Collectibles | 64 | 27 | 26 | 0 | 1 | 0 | 37 |
| Vendors | 68 | 32 | 25 | 6 | 0 | 1 | 36 |

Two vendor groups in the broad snapshot already have distinct products (one passes compatibility); all remain untouched. Missing/contradictory data or variant ambiguity is intentionally not merged. The snapshot does not include pairs lacking a shared catalog ID.

## Verification
- Migration registered as 20261231165534. Verified database function execution denied to anon/authenticated and allowed only to service role; security invoker.
- Test suite covers automatic pair, scope, account switching/cache, stock priority, dedup and import/queue behavior. Build gate required before push.
- No production import/pull/push performed as a test, and no live listing prices or quantities changed by a test.
- Existing catalog-only products keep local inventory on attachment; use a later verified traditional event/pull, not an unverified background value. Historical products already separate require a separate reconciliation decision. Multiple variation pairs require exact variant mapping before automatic linking.
