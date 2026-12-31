import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.7";
import { getCorsHeaders, handleOptions } from "../_shared/cors.ts";
import { triggerZincVerificationIfNeeded } from "../_shared/order-payments.ts";
import { getValidMlToken, MlAccountReauthError } from "../_shared/mlAuth.ts";
import { resolveCategoryForMlItem } from "../_shared/mlCategoryMapper.ts";
import { attachIndexedSibling } from "../_shared/mlAutomaticPair.ts";

const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";

async function getValidTokenForSeller(supabase: any, sellerId: string, fetchFn: typeof fetch = fetch) {
  return await getValidMlToken(supabase, sellerId, fetchFn);
}

async function enqueueSiblingMlStockSync(
  supabase: any,
  params: {
    sourceMlItemId: string;
    sellerId: string;
    variantId: string | null;
    vendorProductVariantId: string | null;
    newStock: number;
  }
) {
  try {
    let query = supabase
      .from('ml_catalog_links')
      .select('product_id, variant_id, ml_item_id, seller_id')
      .eq('seller_id', params.sellerId)
      .eq('sync_stock', true)
      .neq('ml_item_id', params.sourceMlItemId);

    if (params.vendorProductVariantId) {
      query = query.eq('vendor_product_variant_id', params.vendorProductVariantId);
    } else if (params.variantId) {
      query = query.eq('variant_id', params.variantId).is('vendor_product_variant_id', null);
    } else {
      return;
    }

    const { data: siblings } = await query;
    if (!siblings?.length) return;

    for (const sib of siblings) {
      // Cancel any stale pending sync_stock items for this sibling so older events cannot overwrite newer stock
      await supabase
        .from('ml_sync_queue')
        .update({ status: 'completed', last_error: 'superseded_by_newer_stock_event', processed_at: new Date().toISOString() })
        .eq('ml_item_id', sib.ml_item_id)
        .eq('seller_id', params.sellerId)
        .eq('action', 'sync_stock')
        .eq('status', 'pending');

      await supabase.from('ml_sync_queue').insert({
        product_id: sib.product_id,
        variant_id: sib.variant_id,
        ml_item_id: sib.ml_item_id,
        seller_id: sib.seller_id,
        action: 'sync_stock',
        payload: {
          inventory_count: Math.max(0, params.newStock),
          source_ml_item_id: params.sourceMlItemId,
          enqueued_at: new Date().toISOString(),
        },
        status: 'pending',
        retry_count: 0,
      });
    }
  } catch (err: any) {
    console.error('[Webhook Process] Sibling ML stock sync enqueue error:', err.message);
  }
}

async function processEvent(supabase: any, eventId: string, fetchFn: typeof fetch = fetch) {
  const { data: event, error: fetchErr } = await supabase
    .from('ml_incoming_events')
    .select('*')
    .eq('id', eventId)
    .single();

  if (fetchErr || !event) {
    console.error(`[Webhook Process] Event ${eventId} not found`);
    return;
  }

  // Set processing status
  await supabase
    .from('ml_incoming_events')
    .update({ status: 'processing', attempts: event.attempts + 1, last_error: null })
    .eq('id', eventId);

  try {
    const sellerId = event.seller_id;
    if (!sellerId) {
      throw new Error("Missing seller_id in event metadata");
    }

    const token = await getValidTokenForSeller(supabase, sellerId, fetchFn);
    if (!token) {
      throw new Error(`No active Mercado Libre connection found for seller: ${sellerId}`);
    }

    const headers = { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' };

    // Fetch vendor_id from seller account
    const { data: sellerAcc } = await supabase
      .from('ml_seller_accounts')
      .select('vendor_id, default_store_id')
      .eq('seller_id', sellerId)
      .maybeSingle();
    if (!sellerAcc) throw new Error('Mercado Libre account not found');
    const vendorId = sellerAcc.vendor_id || null;

    // ═══ Topic: orders / orders_v2 ═══
    if (event.topic === 'orders' || event.topic === 'orders_v2' || event.topic === 'orders_feed') {
      const orderId = event.resource.split('/').pop();
      console.log(`[Webhook Process] Processing order ${orderId}...`);

      const orderRes = await fetchFn(`https://api.mercadolibre.com/orders/${orderId}`, { headers });
      if (!orderRes.ok) {
        throw new Error(`Failed to fetch order ${orderId} from ML (HTTP ${orderRes.status})`);
      }
      const mlOrder = await orderRes.json();

      // Check if order already exists locally
      const { data: existingOrder } = await supabase
        .from('orders')
        .select('id, status')
        .eq('ml_order_id', orderId)
        .maybeSingle();

      if (!existingOrder) {
        // Fetch shipping address details if exists
        let shippingAddressObj = {
          first_name: mlOrder.buyer?.first_name || 'Comprador',
          last_name: mlOrder.buyer?.last_name || 'ML',
          phone: mlOrder.buyer?.phone?.number || '',
          street: 'Retiro en sucursal / Ver ML',
          city: 'Montevideo',
          department: 'Montevideo',
          shipping_method: 'mercadolibre'
        };

        if (mlOrder.shipping && mlOrder.shipping.id) {
          const shipRes = await fetchFn(`https://api.mercadolibre.com/shipments/${mlOrder.shipping.id}`, { headers });
          if (shipRes.ok) {
            const mlShip = await shipRes.json();
            const addr = mlShip.receiver_address || {};
            shippingAddressObj = {
              first_name: mlShip.receiver_name || mlOrder.buyer?.first_name || 'Comprador',
              last_name: mlOrder.buyer?.last_name || 'ML',
              phone: mlShip.receiver_phone || mlOrder.buyer?.phone?.number || '',
              street: `${addr.street_name || ''} ${addr.street_number || ''} ${addr.comment || ''}`.trim(),
              city: addr.city?.name || 'Montevideo',
              department: addr.state?.name || 'Montevideo',
              shipping_method: 'mercadolibre'
            };
          }
        }

        // Calculate order amounts
        const totalAmount = Number(mlOrder.total_amount || 0);

        // Create Order local record
        const { data: newOrder, error: orderErr } = await supabase
          .from('orders')
          .insert({
            total_amount: totalAmount,
            currency: mlOrder.currency_id || 'UYU',
            status: mlOrder.status === 'paid' ? 'paid' : 'pending',
            payment_status: mlOrder.status === 'paid' ? 'approved' : 'pending_payment',
            payment_method: 'MercadoPago',
            payment_id: mlOrder.payments?.[0]?.id?.toString() || null,
            customer_email: mlOrder.buyer?.email || `ml-buyer-${mlOrder.buyer?.id}@mercadolibre.com`,
            customer_phone: mlOrder.buyer?.phone?.number || '',
            shipping_address: shippingAddressObj,
            ml_order_id: orderId,
            payment_processed_at: mlOrder.status === 'paid' ? new Date().toISOString() : null
          })
          .select()
          .single();

        if (orderErr) throw new Error(`Failed to create local order: ${orderErr.message}`);

        // Process order items
        const orderItems = mlOrder.order_items || [];
        for (const item of orderItems) {
          const mlItemId = item.item?.id;
          const qty = Number(item.quantity || 1);
          const price = Number(item.unit_price || 0);

          // Find local catalog mapping (variation-aware)
          const mlVariationId = item.item?.variation_id ? String(item.item.variation_id) : null;
          let link: any = null;
          if (mlVariationId) {
            const { data: varLink } = await supabase
              .from('ml_catalog_links')
              .select('product_id, variant_id, vendor_product_id, vendor_product_variant_id, sync_stock')
              .eq('ml_item_id', mlItemId)
              .eq('ml_variation_id', mlVariationId)
              .maybeSingle();
            link = varLink;
          }
          if (!link) {
            const { data: baseLink } = await supabase
              .from('ml_catalog_links')
              .select('product_id, variant_id, vendor_product_id, vendor_product_variant_id, sync_stock')
              .eq('ml_item_id', mlItemId)
              .limit(1)
              .maybeSingle();
            link = baseLink;
          }

          if (link) {
            // Insert order item
            const { error: itemErr } = await supabase
              .from('order_items')
              .insert({
                order_id: newOrder.id,
                product_id: link.product_id,
                variant_id: link.variant_id,
                quantity: qty,
                unit_price: price,
                total_price: price * qty,
                vendor_id: vendorId
              });

            if (itemErr) {
              console.error(`[Webhook Process] Error inserting order item:`, itemErr.message);
            }

            // Deduct master stock
            const { error: invErr } = await supabase.rpc("decrement_inventory", {
              p_variant_id: link.variant_id,
              p_quantity: qty,
              p_skip_ml_sync: true
            });
            if (invErr) console.error(`[Webhook Process] Master inventory decrement failed:`, invErr.message);

            // Deduct vendor variants stock if applicable
            let resolvedNewStock: number | null = null;
            if (link.vendor_product_variant_id) {
              const { data: vvVariant } = await supabase
                .from('vendor_product_variants')
                .select('inventory_count')
                .eq('id', link.vendor_product_variant_id)
                .maybeSingle();

              if (vvVariant) {
                const newStock = Math.max((vvVariant.inventory_count || 0) - qty, 0);
                resolvedNewStock = newStock;
                const { error: vvErr } = await supabase
                  .from('vendor_product_variants')
                  .update({
                    inventory_count: newStock,
                    skip_ml_sync: true
                  })
                  .eq('id', link.vendor_product_variant_id);
                if (vvErr) console.error(`[Webhook Process] Vendor product variant decrement failed:`, vvErr.message);
              }
            } else if (link.variant_id) {
              const { data: pv } = await supabase
                .from('product_variants')
                .select('inventory_count')
                .eq('id', link.variant_id)
                .maybeSingle();
              if (pv) resolvedNewStock = Math.max(pv.inventory_count || 0, 0);
            }

            if (resolvedNewStock !== null) {
              await enqueueSiblingMlStockSync(supabase, {
                sourceMlItemId: mlItemId,
                sellerId,
                variantId: link.variant_id || null,
                vendorProductVariantId: link.vendor_product_variant_id || null,
                newStock: resolvedNewStock,
              });
            }
          } else {
            console.warn(`[Webhook Process] Order item ${mlItemId} has no local catalog link. Skipping inventory decrement.`);
            // Create unlinked item in order_items for catalog consistency
            await supabase
              .from('order_items')
              .insert({
                order_id: newOrder.id,
                product_id: null,
                variant_id: null,
                quantity: qty,
                unit_price: price,
                total_price: price * qty,
                vendor_id: vendorId
              });
          }
        }

        // Log success audit
        await supabase.from('ml_import_logs').insert({
          seller_id: sellerId,
          action: 'webhook_order_created',
          status: 'success',
          details: {
            ml_order_id: orderId,
            local_order_id: newOrder.id,
            total_items: orderItems.length
          }
        });
      } else {
        // Order exists, check if status changed to paid
        const newStatus = mlOrder.status === 'paid' ? 'paid' : existingOrder.status;
        if (existingOrder.status !== 'paid' && newStatus === 'paid') {
          await supabase
            .from('orders')
            .update({
              status: 'paid',
              payment_status: 'approved',
              payment_processed_at: new Date().toISOString(),
              payment_id: mlOrder.payments?.[0]?.id?.toString() || null
            })
            .eq('id', existingOrder.id);

          // Order already existed; stock was already decremented when created by webhook.
          // Do not double-decrement on pending -> paid transition.

          // Log success audit
          await supabase.from('ml_import_logs').insert({
             seller_id: sellerId,
             action: 'webhook_order_paid',
             status: 'success',
             details: {
               ml_order_id: orderId,
               local_order_id: existingOrder.id
             }
          });

          await triggerZincVerificationIfNeeded(
            supabase,
            supabaseUrl,
            supabaseServiceKey,
            existingOrder.id
          );
        }
      }
    }
    // ═══ Topic: items ═══
    else if (event.topic === 'items') {
      const mlItemId = event.resource.split('/').pop();
      console.log(`[Webhook Process] Processing item ${mlItemId} update...`);

      const itemRes = await fetchFn(`https://api.mercadolibre.com/items/${mlItemId}`, { headers });
      if (!itemRes.ok) {
        throw new Error(`Failed to fetch item ${mlItemId} from ML (HTTP ${itemRes.status})`);
      }
      const mlItem = await itemRes.json();
      if (String(mlItem.seller_id) !== String(sellerId) || mlItem.id !== mlItemId) {
        throw new Error("Item notification does not belong to the seller");
      }

      // Find staging raw record
      const { data: rawRecord } = await supabase
        .from('ml_raw_items')
        .select('*')
        .eq('seller_id', sellerId)
        .eq('ml_item_id', mlItemId)
        .maybeSingle();

      const sellerSku =
        mlItem.seller_custom_field ||
        mlItem.attributes?.find((a: any) => a.id === 'SELLER_SKU' || a.id === 'SKU')?.value_name ||
        null;
      const gtin = mlItem.attributes?.find((a: any) => a.id === 'GTIN' || a.id === 'EAN' || a.id === 'UPC')?.value_name || null;
      const brand = mlItem.attributes?.find((a: any) => a.id === 'BRAND')?.value_name || null;

      if (rawRecord) {
        // Update raw staging values without overwriting user's draft_overrides
        const meta = rawRecord.raw_payload?.normalized_metadata || {};
        meta.extracted_seller_sku = sellerSku || meta.extracted_seller_sku;
        
        const newPayload = {
          ...mlItem,
          description: rawRecord.raw_payload?.description || mlItem.title,
          normalized_metadata: meta
        };

        await supabase
          .from('ml_raw_items')
          .update({
            title: mlItem.title,
            price: Number(mlItem.price || 0),
            currency_id: mlItem.currency_id || rawRecord.currency_id,
            catalog_product_id: mlItem.catalog_product_id || null,
            available_quantity: Number(mlItem.available_quantity || 0),
            ml_status: mlItem.status || 'active',
            sku: sellerSku || rawRecord.sku,
            gtin: gtin || rawRecord.gtin,
            brand: brand || rawRecord.brand,
            ml_category_id: mlItem.category_id || rawRecord.ml_category_id,
            ml_last_updated_at: mlItem.last_updated || new Date().toISOString(),
            raw_payload: newPayload,
            updated_at: new Date().toISOString()
          })
          .eq('id', rawRecord.id);
      } else {
        // Auto-detect new ML publication if account has auto_detect or auto_publish enabled
        const { data: accCfg } = await supabase
          .from('ml_seller_accounts')
          .select('import_mode')
          .eq('seller_id', sellerId)
          .maybeSingle();
        if (accCfg && accCfg.import_mode !== 'manual') {
          const catRes = await resolveCategoryForMlItem(supabase, {
            mlCategoryId: mlItem.category_id,
            title: mlItem.title || '',
            brand,
            condition: mlItem.condition,
            vendorId,
          });
          await supabase.from('ml_raw_items').insert({
            seller_id: sellerId,
            ml_item_id: mlItemId,
            catalog_product_id: mlItem.catalog_product_id || null,
            title: mlItem.title,
            price: Number(mlItem.price || 0),
            currency_id: mlItem.currency_id || 'UYU',
            available_quantity: Number(mlItem.available_quantity || 0),
            permalink: mlItem.permalink || null,
            thumbnail: (mlItem.pictures?.[0]?.secure_url || mlItem.thumbnail || '').replace('http://', 'https://'),
            status: 'pending',
            import_state: catRes.categoryId ? 'ready' : 'new',
            ml_status: mlItem.status || 'active',
            sku: sellerSku,
            gtin,
            brand,
            ml_category_id: mlItem.category_id || null,
            suggested_category_id: catRes.categoryId,
            suggested_subcategory_id: catRes.subcategoryId,
            ml_last_updated_at: mlItem.last_updated || new Date().toISOString(),
            raw_payload: mlItem,
          });
        }
      }

      // An incoming verified counterpart reuses the exact existing product/offer/variant.
      if (mlItem.catalog_product_id || mlItem.item_relations?.length || mlItem.parent_item_id) {
        const {data: indexed} = await supabase.from('ml_raw_items').select('*')
          .eq('seller_id', sellerId).eq('ml_item_id', mlItemId).maybeSingle();
        if (indexed) {
          try {
            let storeId = sellerAcc.default_store_id || null;
            if (vendorId && !storeId) {
              const {data: stores} = await supabase.from('vendor_stores').select('id')
                .eq('vendor_id', vendorId).eq('status','active').limit(2);
              if (stores?.length === 1) storeId = stores[0].id;
            }
            await attachIndexedSibling(supabase, indexed, {sellerId:String(sellerId), vendorId, defaultStoreId:storeId});
          } catch (err: any) {
            console.warn('[ML auto-pair] webhook resolution deferred:', err.message);
          }
        }
      }

      // Sync stock and channel metadata back to linked variants (respecting sync_stock & out-of-order timestamps)
      const { data: links, error: linksErr } = await supabase
        .from('ml_catalog_links')
        .select('id, product_id, variant_id, vendor_product_id, vendor_product_variant_id, ml_variation_id, listing_type_ml, is_primary, sync_stock, last_ml_event_at, last_local_stock_sync_at, last_verified_stock')
        .eq('seller_id', sellerId)
        .eq('ml_item_id', mlItemId);

      if (linksErr) throw linksErr;
      const eventSentAtMs = event.sent_at ? new Date(event.sent_at).getTime() : Date.now();
      const isCatalogItemPayload = Boolean(mlItem.catalog_listing);

      for (const link of (links || [])) {
        if (link.last_ml_event_at && new Date(link.last_ml_event_at).getTime() >= eventSentAtMs) continue;
        // Prevent malformed historical links from crossing seller/offer ownership.
        const {data: owner} = await supabase.from('products').select('vendor_id').eq('id', link.product_id).maybeSingle();
        if (!owner || owner.vendor_id !== vendorId) continue;
        if (vendorId) {
          const {data: offer} = await supabase.from('vendor_products').select('vendor_id,product_id').eq('id',link.vendor_product_id).maybeSingle();
          const {data: variant} = await supabase.from('vendor_product_variants').select('vendor_product_id,variant_id').eq('id',link.vendor_product_variant_id).maybeSingle();
          if (!offer || offer.vendor_id !== vendorId || offer.product_id !== link.product_id ||
              !variant || variant.vendor_product_id !== link.vendor_product_id || variant.variant_id !== link.variant_id) continue;
        } else if (link.vendor_product_id || link.vendor_product_variant_id) continue;
        // Update channel metadata on ml_catalog_links (never auto-pause Collectibles product!)
        await supabase
          .from('ml_catalog_links')
          .update({
            ml_status: mlItem.status || 'active',
            ml_price: Number(mlItem.price || 0),
            ml_currency: mlItem.currency_id,
            last_ml_event_at: new Date(eventSentAtMs).toISOString(),
          })
          .eq('id', link.id);

        if (link.sync_stock === false) {
          continue; // Respect selective stock sync switch
        }

        // Out-of-order / duplicate event guard
        const lastEventMs = link.last_ml_event_at ? new Date(link.last_ml_event_at).getTime() : 0;
        const lastLocalSyncMs = link.last_local_stock_sync_at ? new Date(link.last_local_stock_sync_at).getTime() : 0;
        if (lastEventMs >= eventSentAtMs || lastLocalSyncMs > eventSentAtMs) {
          continue;
        }

        if (typeof mlItem.available_quantity !== 'number') continue;
        let newMlStock = mlItem.available_quantity;
        if (link.ml_variation_id && Array.isArray(mlItem.variations)) {
          const matchedVar = mlItem.variations.find((v: any) => String(v.id) === String(link.ml_variation_id));
          if (matchedVar && typeof matchedVar.available_quantity === 'number') {
            newMlStock = matchedVar.available_quantity;
          } else continue;
        }

        // Mandatory Stock Rule (Section 4):
        // A catalog listing MUST NEVER overwrite the inventory of a traditional sibling.
        if ((isCatalogItemPayload || link.listing_type_ml === 'catalog') && link.variant_id) {
          let tradQuery = supabase
            .from('ml_catalog_links')
            .select('ml_item_id, last_verified_stock')
            .eq('seller_id', sellerId)
            .eq('variant_id', link.variant_id)
            .eq('product_id', link.product_id)
            .eq('listing_type_ml', 'traditional')
            .neq('ml_item_id', mlItemId)
            .limit(1);
          if (link.vendor_product_variant_id) {
            tradQuery = tradQuery.eq('vendor_product_variant_id', link.vendor_product_variant_id);
          } else tradQuery = tradQuery.is('vendor_product_variant_id', null);
          const { data: tradSibling, error: tradErr } = await tradQuery.maybeSingle();
          if (tradErr) throw tradErr;

          if (tradSibling) {
            const { data: currVar } = link.vendor_product_variant_id
              ? await supabase.from('vendor_product_variants').select('inventory_count').eq('id', link.vendor_product_variant_id).maybeSingle()
              : await supabase.from('product_variants').select('inventory_count').eq('id', link.variant_id).maybeSingle();
            const currentTradStock = Number(currVar?.inventory_count ?? tradSibling.last_verified_stock ?? 0);

            if (currentTradStock !== newMlStock) {
              await supabase.from('ml_catalog_links').update({
                stock_inconsistency_detected: true,
                stock_inconsistency_details: {
                  traditional_ml_item_id: tradSibling.ml_item_id,
                  traditional_stock: currentTradStock,
                  catalog_stock: newMlStock,
                  detected_at: new Date().toISOString(),
                },
              }).eq('id', link.id);

              await supabase.from('ml_stock_inconsistencies').insert({
                seller_id: sellerId,
                product_id: link.product_id,
                variant_id: link.variant_id,
                traditional_ml_item_id: tradSibling.ml_item_id,
                catalog_ml_item_id: mlItemId,
                traditional_stock: currentTradStock,
                catalog_stock: newMlStock,
                resolved_stock: currentTradStock,
                inconsistency_type: 'trad_vs_catalog_diff',
                details: { source: 'webhook_items_catalog_ignored' },
              });
            }
            // Never overwrite traditional inventory from catalog webhook
            continue;
          }
        }
        
        // Sync bidirectional stock from ML (only enqueue siblings if stock actually changed)
        let stockChanged = false;
        if (link.vendor_product_variant_id) {
           const { data: currVV } = await supabase
             .from('vendor_product_variants')
             .select('inventory_count')
             .eq('id', link.vendor_product_variant_id)
             .maybeSingle();
           stockChanged = currVV ? currVV.inventory_count !== newMlStock : true;
           const { error: vvErr } = await supabase
             .from('vendor_product_variants')
             .update({ 
               inventory_count: newMlStock,
               skip_ml_sync: true // Prevent anti-loop triggers
             })
             .eq('id', link.vendor_product_variant_id);
           
           if (vvErr) {
             console.error(`[Webhook Process] Error updating vendor product variant ${link.vendor_product_variant_id}:`, vvErr.message);
           } else {
             console.log(`[Webhook Process] Successfully updated vendor product variant ${link.vendor_product_variant_id} stock to ${newMlStock}`);
           }
        } else if (link.variant_id) {
           const { data: currPV } = await supabase
             .from('product_variants')
             .select('inventory_count')
             .eq('id', link.variant_id)
             .maybeSingle();
           stockChanged = currPV ? currPV.inventory_count !== newMlStock : true;
           await supabase
             .from('product_variants')
             .update({
               inventory_count: newMlStock,
               skip_ml_sync: true,
               updated_at: new Date().toISOString()
             })
             .eq('id', link.variant_id);
        }

        if (stockChanged) {
          await enqueueSiblingMlStockSync(supabase, {
            sourceMlItemId: mlItemId,
            sellerId,
            variantId: link.variant_id || null,
            vendorProductVariantId: link.vendor_product_variant_id || null,
            newStock: newMlStock,
          });
        }
      }

      // Log success audit
      await supabase.from('ml_import_logs').insert({
        seller_id: sellerId,
        action: 'webhook_item_updated',
        status: 'success',
        details: {
          ml_item_id: mlItemId,
          ml_status: mlItem.status,
          ml_stock: mlItem.available_quantity
        }
      });
    }
    // ═══ Topic: questions / messages / others ═══
    else {
      console.log(`[Webhook Process] Skipping unhandled topic: ${event.topic}`);
    }

    // Set processed status
    await supabase
      .from('ml_incoming_events')
      .update({ status: 'processed', processed_at: new Date().toISOString() })
      .eq('id', eventId);

  } catch (err: any) {
    console.error(`[Webhook Process] Error processing event ${eventId}:`, err.message);

    // If account requires reauth or is suspended, suspend processing cleanly without endless retries
    if (err instanceof MlAccountReauthError || err?.name === 'MlAccountReauthError') {
      await supabase
        .from('ml_incoming_events')
        .update({
          status: 'ignored_reauth_required',
          last_error: err.message,
          processed_at: new Date().toISOString()
        })
        .eq('id', eventId);
      return;
    }

    const isDeadLetter = event.attempts + 1 >= 3;
    const finalStatus = isDeadLetter ? 'dead_letter' : 'failed';

    await supabase
      .from('ml_incoming_events')
      .update({
        status: finalStatus,
        last_error: err.message,
        processed_at: new Date().toISOString()
      })
      .eq('id', eventId);

    // If dead letter, insert to dlq table
    if (isDeadLetter) {
      await supabase
        .from('ml_dead_letter_queue')
        .insert({
          event_id: eventId,
          resource: event.resource,
          topic: event.topic,
          seller_id: event.seller_id,
          raw_payload: event.raw_payload,
          error_message: err.message
        });

      await supabase.from('ml_import_logs').insert({
        seller_id: event.seller_id,
        action: 'webhook_dead_letter',
        status: 'error',
        details: {
          event_id: eventId,
          error: err.message,
          resource: event.resource
        }
      });

      // Trigger critical DLQ alert
      try {
        const { sendAlert } = await import("../_shared/alerts.ts");
        await sendAlert(supabase, {
          alertType: "dead_letter",
          severity: "critical",
          message: `Webhook event moved to Dead Letter Queue: ${err.message}`,
          details: { event_id: eventId, resource: event.resource, topic: event.topic, error: err.message },
          sellerId: event.seller_id
        });
      } catch (e: any) {
        console.error("Alert trigger failed in DLQ webhook error handler:", e.message);
      }
    } else {
      // Trigger warning webhook failure alert
      try {
        const { sendAlert } = await import("../_shared/alerts.ts");
        await sendAlert(supabase, {
          alertType: "webhook_failure",
          severity: "warning",
          message: `Webhook processing attempt ${event.attempts + 1} failed: ${err.message}`,
          details: { event_id: eventId, resource: event.resource, topic: event.topic, attempt: event.attempts + 1, error: err.message },
          sellerId: event.seller_id
        });
      } catch (e: any) {
        console.error("Alert trigger failed in webhook retry handler:", e.message);
      }
    }
  }
}

Deno.serve(async (req) => {
  const options = handleOptions(req);
  if (options) return options;

  const supabase = createClient(supabaseUrl, supabaseServiceKey);

  const isDev = Deno.env.get('ENVIRONMENT') === 'development' || Deno.env.get('ALLOW_TEST_BYPASS') === 'true';
  const bypassSecret = isDev ? Deno.env.get('TEST_BYPASS_SECRET') : null;
  const isTestBypass = !!(bypassSecret && req.headers.get('x-test-bypass') === bypassSecret);

  // Mock fetch functions for testing
  const mockOrderPayload = {
    id: 2000003508419054,
    status: "paid",
    total_amount: 1450.00,
    currency_id: "UYU",
    buyer: {
      id: 99988877,
      first_name: "John",
      last_name: "Doe",
      email: "johndoe@test.local",
      phone: { number: "099123456" }
    },
    shipping: { id: 4000000000 },
    payments: [{ id: 777666555, status: "approved" }],
    order_items: [{
      item: { id: "MLU615456398" },
      quantity: 1,
      unit_price: 1450.00
    }]
  };

  const mockShipmentPayload = {
    id: 4000000000,
    receiver_name: "John Doe Delivery",
    receiver_phone: "099123456",
    receiver_address: {
      street_name: "Av. Italia",
      street_number: "4567",
      comment: "Apto 302",
      city: { name: "Montevideo" },
      state: { name: "Montevideo" }
    }
  };

  const mockItemPayload = {
    id: "MLU615456398",
    title: "Harry Potter! Llaveros Plush - Cedric Diggory Amarillo",
    price: 1450.00,
    available_quantity: 2,
    status: "active",
    attributes: [{ id: "SELLER_SKU", value_name: "4895205606166" }]
  };

  const customFetch = async (url: string, init?: any) => {
    if (isTestBypass) {
      console.log(`[Mock Webhook Fetch] Intercepting URL: ${url}`);
      const parsed = new URL(url);
      const path = parsed.pathname;

      if (path === "/oauth/token") {
        return new Response(JSON.stringify({ access_token: "mock-new-token", expires_in: 3600 }), { status: 200 });
      }
      if (path.startsWith("/orders/")) {
        return new Response(JSON.stringify(mockOrderPayload), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (path.startsWith("/shipments/")) {
        return new Response(JSON.stringify(mockShipmentPayload), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (path.startsWith("/items/")) {
        return new Response(JSON.stringify(mockItemPayload), { status: 200, headers: { "Content-Type": "application/json" } });
      }
    }
    return fetch(url, init);
  };

  try {
    const body = await req.json();
    const action = body.action;

    // Check Kill Switch for non-test actions
    const isTestAction = action === 'test_cleanup' ||
      action === 'test_assertion' ||
      action === 'test_decrement_inventory' ||
      action === 'test_cancel_order' ||
      action === 'test_expire_token' ||
      action === 'get_dlq_test' ||
      action === 'test_set_kill_switch' ||
      action === 'test_simulate_backlog' ||
      action === 'test_set_token_expiry';
    
    if (!isTestAction) {
      const { data: wsData } = await supabase
        .from('site_settings')
        .select('value')
        .eq('key', 'ml_webhooks_enabled')
        .maybeSingle();
      
      if (wsData?.value === 'false') {
        console.warn("[Webhook Server] Webhook processing is globally disabled (ml_webhooks_enabled = false). Aborting request.");
        return new Response(
          JSON.stringify({ success: false, error: "Webhooks are globally disabled", message: "Webhooks are globally disabled" }), 
          { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" }, status: 200 }
        );
      }
    }

    // ═══ Action: process_event (DB Webhook or Sweep trigger) ═══
    if (action === 'process_event') {
      const eventId = body.event_id;
      if (!eventId) throw new Error("Missing event_id");
      await processEvent(supabase, eventId, customFetch);
      return new Response(JSON.stringify({ success: true, processed: eventId }), { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } });
    }

    // ═══ Action: sweep (Cron job / manual Sweep) ═══
    if (action === 'sweep') {
      const { data: pendingEvents, error } = await supabase
        .from('ml_incoming_events')
        .select('id')
        .in('status', ['pending', 'failed'])
        .lt('attempts', 3)
        .order('created_at', { ascending: true })
        .limit(10);

      if (error) throw error;

      const processedIds = [];
      for (const ev of (pendingEvents || [])) {
        await processEvent(supabase, ev.id, customFetch);
        processedIds.push(ev.id);
      }

      return new Response(JSON.stringify({ success: true, swept_count: processedIds.length, ids: processedIds }), { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } });
    }

    // ═══ Action: get_dlq_test (For automated testing RLS bypass) ═══
    if (action === 'get_dlq_test') {
      if (!isTestBypass) {
        return new Response(JSON.stringify({ error: "Unauthorized test action" }), { status: 401, headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } });
      }
      const sellerId = body.seller_id;
      const { data, error } = await supabase
        .from('ml_dead_letter_queue')
        .select('id, resource, seller_id, error_message')
        .eq('seller_id', sellerId)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (error) throw error;
      return new Response(JSON.stringify({ success: true, data }), { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } });
    }

    // ═══ Action: test_cleanup (For automated testing RLS bypass) ═══
    if (action === 'test_cleanup') {
      if (!isTestBypass) {
        return new Response(JSON.stringify({ error: "Unauthorized test action" }), { status: 401, headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } });
      }
      
      // Delete test orders
      await supabase.from('orders').delete().eq('ml_order_id', '2000003508419054');
      await supabase.from('orders').delete().eq('ml_order_id', '2000003508419055');
      // Delete test events
      await supabase.from('ml_incoming_events').delete().eq('resource', '/orders/2000003508419054');
      await supabase.from('ml_incoming_events').delete().eq('resource', '/orders/2000003508419055');
      await supabase.from('ml_incoming_events').delete().eq('resource', '/items/MLU000000000');
      // Delete test alerts
      await supabase.from('ml_alerts').delete().eq('alert_type', 'test_alert');
      await supabase.from('ml_alerts').delete().eq('alert_type', 'dead_letter');
      await supabase.from('ml_alerts').delete().eq('alert_type', 'oauth_expired');
      await supabase.from('ml_alerts').delete().eq('alert_type', 'webhook_failure');
      await supabase.from('ml_alerts').delete().eq('alert_type', 'stock_mismatch');
      await supabase.from('ml_alerts').delete().eq('alert_type', 'sync_queue_backlog');
      await supabase.from('ml_alerts').delete().eq('alert_type', 'oauth_expiring');
      // Delete simulated backlog items
      await supabase.from('ml_sync_queue').delete().eq('ml_item_id', 'MLU_MOCK_BACKLOG');

      return new Response(JSON.stringify({ success: true, message: "Test data cleaned up successfully" }), { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } });
    }

    // ═══ Action: test_process_event_verbose ═══
    if (action === 'test_process_event_verbose') {
      if (!isTestBypass) {
         return new Response(JSON.stringify({ error: "Unauthorized test action" }), { status: 401, headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } });
      }
      
      const mlItemId = "MLU615886931";
      const logs = [];
      logs.push("Fetching links...");
      const { data: links, error: lErr } = await supabase
        .from('ml_catalog_links')
        .select('vendor_product_id, vendor_product_variant_id')
        .eq('ml_item_id', mlItemId);
      logs.push({ lErr, links });

      for (const link of (links || [])) {
        if (link.vendor_product_variant_id) {
           logs.push(`Updating ${link.vendor_product_variant_id}...`);
           const { data, error: vvErr } = await supabase
             .from('vendor_product_variants')
             .update({ 
               inventory_count: body.qty || 9,
               skip_ml_sync: true,
               updated_at: new Date().toISOString() 
             })
             .eq('id', link.vendor_product_variant_id)
             .select('*');
           logs.push({ updatedData: data, vvErr });
        }
      }

      return new Response(JSON.stringify({ success: true, logs }), { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } });
    }

    // ═══ Action: test_assertion (For automated testing RLS bypass) ═══
    if (action === 'test_assertion') {
      if (!isTestBypass) {
        return new Response(JSON.stringify({ error: "Unauthorized test action" }), { status: 401, headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } });
      }
      
      const orderId = body.ml_order_id;
      const variantId = body.variant_id;
      const vendorVariantId = body.vendor_product_variant_id;
      const sellerId = body.seller_id;
      const eventResource = body.event_resource;

      let order = null;
      if (orderId) {
        const { data, error } = await supabase.from('orders').select('*').eq('ml_order_id', orderId).maybeSingle();
        if (error) console.error("[Test Assertion] orders query error:", error.message);
        order = data;
      }

      let variant = null;
      if (variantId) {
        const { data, error } = await supabase.from('product_variants').select('inventory_count').eq('id', variantId).maybeSingle();
        if (error) console.error("[Test Assertion] variants query error:", error.message);
        variant = data;
      }

      let vendorVariant = null;
      if (vendorVariantId) {
        const { data, error } = await supabase.from('vendor_product_variants').select('inventory_count').eq('id', vendorVariantId).maybeSingle();
        if (error) console.error("[Test Assertion] vendor variants query error:", error.message);
        vendorVariant = data;
      }

      let alert = null;
      if (body.alert_type) {
        const { data, error } = await supabase.from('ml_alerts').select('*').eq('alert_type', body.alert_type).order('created_at', { ascending: false }).limit(1).maybeSingle();
        if (error) console.error("[Test Assertion] alerts query error:", error.message);
        alert = data;
      }

      let seller = null;
      if (sellerId) {
        const { data, error } = await supabase.from('ml_seller_accounts').select('*').eq('seller_id', sellerId).maybeSingle();
        if (error) console.error("[Test Assertion] seller query error:", error.message);
        seller = data;
      }

      let event = null;
      if (eventResource) {
        const { data, error } = await supabase.from('ml_incoming_events').select('*').eq('resource', eventResource).order('created_at', { ascending: false }).limit(1).maybeSingle();
        if (error) console.error("[Test Assertion] event query error:", error.message);
        event = data;
      }

      return new Response(JSON.stringify({ success: true, order, variant, vendorVariant, alert, seller, event }), { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } });
    }

    // ═══ Action: test_cancel_order (For automated testing RLS bypass) ═══
    if (action === 'test_cancel_order') {
      if (!isTestBypass) {
        return new Response(JSON.stringify({ error: "Unauthorized test action" }), { status: 401, headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } });
      }
      const orderId = body.order_id;
      const { error } = await supabase
        .from('orders')
        .update({ status: 'cancelled' })
        .eq('id', orderId);
      if (error) throw error;
      return new Response(JSON.stringify({ success: true }), { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } });
    }

    // ═══ Action: test_expire_token (For automated testing RLS bypass) ═══
    if (action === 'test_expire_token') {
      if (!isTestBypass) {
        return new Response(JSON.stringify({ error: "Unauthorized test action" }), { status: 401, headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } });
      }
      const sellerId = body.seller_id;
      const pastDate = new Date(Date.now() - 3600 * 1000).toISOString();
      const { error } = await supabase
        .from('ml_seller_accounts')
        .update({ expires_at: pastDate })
        .eq('seller_id', sellerId);
      if (error) throw error;
      return new Response(JSON.stringify({ success: true }), { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } });
    }

    // ═══ Action: test_set_kill_switch (For automated testing RLS bypass) ═══
    if (action === 'test_set_kill_switch') {
      if (!isTestBypass) {
        return new Response(JSON.stringify({ error: "Unauthorized test action" }), { status: 401, headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } });
      }
      const enabled = body.enabled;
      const { error } = await supabase
        .from('site_settings')
        .upsert({
          key: 'ml_webhooks_enabled',
          value: enabled ? 'true' : 'false',
          updated_at: new Date().toISOString()
        }, { onConflict: 'key' });
      if (error) throw error;
      return new Response(JSON.stringify({ success: true }), { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } });
    }

    // ═══ Action: test_simulate_backlog (For automated testing RLS bypass) ═══
    if (action === 'test_simulate_backlog') {
      if (!isTestBypass) {
        return new Response(JSON.stringify({ error: "Unauthorized test action" }), { status: 401, headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } });
      }
      const sellerId = body.seller_id;
      const variantId = body.variant_id;
      const productId = body.product_id;
      
      const itemsToInsert = [];
      for (let i = 0; i < 55; i++) {
        itemsToInsert.push({
          product_id: productId,
          variant_id: variantId,
          ml_item_id: 'MLU_MOCK_BACKLOG',
          seller_id: sellerId,
          action: 'sync_stock',
          payload: { available_quantity: 10 },
          status: 'pending',
          retry_count: 0
        });
      }
      const { error } = await supabase.from('ml_sync_queue').insert(itemsToInsert);
      if (error) throw error;
      return new Response(JSON.stringify({ success: true }), { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } });
    }

    // ═══ Action: test_set_token_expiry (For automated testing RLS bypass) ═══
    if (action === 'test_set_token_expiry') {
      if (!isTestBypass) {
        return new Response(JSON.stringify({ error: "Unauthorized test action" }), { status: 401, headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } });
      }
      const sellerId = body.seller_id;
      const hoursOffset = body.hours_offset || 0;
      const targetDate = new Date(Date.now() + hoursOffset * 3600 * 1000).toISOString();
      const { error } = await supabase
        .from('ml_seller_accounts')
        .update({ expires_at: targetDate })
        .eq('seller_id', sellerId);
      if (error) throw error;
      return new Response(JSON.stringify({ success: true }), { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } });
    }

    // ═══ Action: test_decrement_inventory (For automated testing RLS bypass) ═══
    if (action === 'test_decrement_inventory') {
      if (!isTestBypass) {
        return new Response(JSON.stringify({ error: "Unauthorized test action" }), { status: 401, headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } });
      }
      
      const variantId = body.variant_id;
      const qty = body.quantity || 1;

      const { error } = await supabase.rpc("decrement_inventory", {
        p_variant_id: variantId,
        p_quantity: qty
      });

      if (error) {
        return new Response(JSON.stringify({ success: false, error: error.message }), { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } });
      }

      return new Response(JSON.stringify({ success: true }), { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } });
    }

    // ═══ External Webhook Event Ingestion ═══
    const resource = body.resource;
    const topic = body.topic;
    const sellerIdStr = (body.user_id || "").toString();
    const appId = body.application_id;
    const sentAtStr = body.sent || new Date().toISOString();

    if (!resource || !topic) {
      return new Response(JSON.stringify({ error: "Invalid webhook payload (missing resource or topic)" }), { status: 400, headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } });
    }

    // 1. Check idempotency: is there an active event in the queue?
    const { data: existingEvent } = await supabase
      .from('ml_incoming_events')
      .select('id, status')
      .eq('resource', resource)
      .eq('topic', topic)
      .eq('seller_id', sellerIdStr)
      .in('status', ['pending', 'processing'])
      .maybeSingle();

    if (existingEvent) {
      console.log(`[Webhook Event] Event already in queue or processing (Resource: ${resource}, Status: ${existingEvent.status}). Skipping...`);
      return new Response(JSON.stringify({ success: true, message: "Duplicate event skipped", id: existingEvent.id }), { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } });
    }

    // 2. Ingest or update the event as pending
    let newEvent = null;
    const { data: insertedEvent, error: insertErr } = await supabase
      .from('ml_incoming_events')
      .insert({
        resource,
        topic,
        seller_id: sellerIdStr,
        application_id: appId,
        sent_at: sentAtStr,
        raw_payload: body,
        status: 'pending',
        attempts: 0,
        last_error: null,
        processed_at: null
      })
      .select()
      .maybeSingle();

    if (insertErr) {
      if (insertErr.message?.includes('duplicate key')) {
        // Reset the existing processed/failed event to pending
        const { data: updatedEvent, error: updateErr } = await supabase
          .from('ml_incoming_events')
          .update({
            status: 'pending',
            attempts: 0,
            last_error: null,
            processed_at: null,
            sent_at: sentAtStr,
            raw_payload: body
          })
          .eq('resource', resource)
          .eq('topic', topic)
          .eq('seller_id', sellerIdStr)
          .select()
          .single();

        if (updateErr) throw updateErr;
        newEvent = updatedEvent;
      } else {
        throw insertErr;
      }
    } else {
      newEvent = insertedEvent;
    }

    if (!newEvent) {
      throw new Error("Failed to register event");
    }

    console.log(`[Webhook Event] Ingested event ${newEvent.id} (Resource: ${resource}, Topic: ${topic}). Responding 200 OK.`);

    // 3. Process event asynchronously in the background
    // EdgeRuntime.waitUntil is supported on Supabase Deno Deploy to keep isolate alive
    if (typeof (globalThis as any).EdgeRuntime !== 'undefined' && (globalThis as any).EdgeRuntime.waitUntil) {
      (globalThis as any).EdgeRuntime.waitUntil(processEvent(supabase, newEvent.id, customFetch));
    } else {
      // Local development background process (non-awaited promise)
      processEvent(supabase, newEvent.id, customFetch).catch(err => {
         console.error(`[Background Error] Failed to process event ${newEvent.id}:`, err.message);
      });
    }

    // Return low-latency response to Mercado Libre (<50ms)
    return new Response(JSON.stringify({ success: true, message: "Event ingested", id: newEvent.id }), { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } });

  } catch (err: any) {
    console.error("mercadolibre-webhook error:", err);
    return new Response(JSON.stringify({ success: false, error: err.message }), { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" }, status: 200 });
  }
});


