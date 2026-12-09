import { guardWorker, workerErrorResponse, workerFetch } from "../_shared/workerGuard.ts";
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { getCorsHeaders, handleOptions } from "../_shared/cors.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.7";
import { resolveZincApiKey } from "../_shared/zinc/index.ts";

serve(async (req) => {
  const optionsResponse = handleOptions(req);
  if (optionsResponse) return optionsResponse;

  let lease: Awaited<ReturnType<typeof guardWorker>> | undefined;
  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
    const serviceClient = createClient(supabaseUrl, serviceRoleKey, { global: { fetch: workerFetch } });
    lease = await guardWorker(req, serviceClient, 'zinc-sync-order-tracking', Deno.env);

    // Fetch active international order items BEFORE resolving credentials
    const activeStatuses = ['zinc_order_created', 'zinc_processing', 'purchased', 'shipped_to_courier'];
    const { data: activeItems, error: activeItemsErr } = await serviceClient
      .from('international_order_items')
      .select('*, order_item:order_items(id, order_id)')
      .in('purchase_status', activeStatuses).not('zinc_order_id', 'is', null).order('last_zinc_status_check_at', { ascending: true, nullsFirst: true }).limit(20);

    if (activeItemsErr) throw activeItemsErr;
    if (!activeItems || activeItems.length === 0) {
      return new Response(JSON.stringify({ success: true, processed: 0, message: "No active international items to track" }), {
        headers: getCorsHeaders(req),
        status: 200
      });
    }

    const keyCache = new Map<"production" | "sandbox", string>();
    let updatedCount = 0;

    for (const item of activeItems) {
      if (lease.expired()) break;
      if (!item.zinc_order_id) continue;

      try {
        const itemEnv: "production" | "sandbox" = item.zinc_environment === "production" ? "production" : "sandbox";
        let apiKey = keyCache.get(itemEnv);
        if (!apiKey) {
          apiKey = await resolveZincApiKey(serviceClient, itemEnv);
          keyCache.set(itemEnv, apiKey);
        }

        // Rotate attempted items even when Zinc fails, so a bad order cannot starve the queue.
        const { error: attemptError } = await serviceClient.from('international_order_items')
          .update({ last_zinc_status_check_at: new Date().toISOString() }).eq('id', item.id);
        if (attemptError) throw attemptError;
        const url = `https://api.zinc.com/orders/${item.zinc_order_id}`;
        const res = await workerFetch(url, { headers: { 'Authorization': `Bearer ${apiKey}` } });
        
        if (!res.ok) {
          console.error(`Error querying Zinc order status for ${item.zinc_order_id}: ${res.status}`);
          continue;
        }

        const zincData = await res.json();
        const updates: any = {
          zinc_response_payload: zincData,
          last_zinc_status_check_at: new Date().toISOString(),
          updated_at: new Date().toISOString()
        };

        const zincStatus = (zincData.status || '').toLowerCase();

        if (zincStatus === 'failed') {
          updates.purchase_status = 'zinc_failed';
          updates.review_reason_code = 'ZINC_REJECTED';
          updates.zinc_error_message = zincData.failure_reason || (zincData.error && zincData.error.message) || "Zinc order placement failed";
          
          // Mark parent order as manual review
          if (item.order_item?.order_id) {
            await serviceClient.from('orders').update({ status: 'manual_review' }).eq('id', item.order_item.order_id);
          }
        } else if (zincStatus === 'processing') {
          updates.purchase_status = 'zinc_processing';
        } else if (zincStatus === 'completed' || zincStatus === 'shipped' || zincStatus === 'delivered' || zincStatus === 'order_placed') {
          updates.purchase_status = zincStatus === 'order_placed' ? 'purchased' : (zincStatus === 'delivered' ? 'delivered_to_courier' : 'shipped_to_courier');

          // Extract V2 tracking numbers
          const trackingNumbers = Array.isArray(zincData.tracking_numbers) ? zincData.tracking_numbers : [];
          if (trackingNumbers.length > 0) {
            const track = trackingNumbers[0];
            updates.purchase_status = 'shipped_to_courier';
            updates.tracking_number = track.tracking_number || item.tracking_number;
            updates.carrier = track.carrier || item.carrier;
            updates.tracking_url = track.url || item.tracking_url;

            if (track.delivered_at || zincStatus === 'delivered') {
              updates.purchase_status = 'delivered_to_courier';
              updates.delivered_to_courier_at = track.delivered_at || new Date().toISOString();
            }
          } else if (zincData.tracking_number) {
            updates.purchase_status = 'shipped_to_courier';
            updates.tracking_number = zincData.tracking_number;
            updates.carrier = zincData.carrier;
            updates.tracking_url = zincData.tracking_url;
          }

          if (zincStatus === 'delivered' && updates.purchase_status !== 'delivered_to_courier') {
            updates.purchase_status = 'delivered_to_courier';
            updates.delivered_to_courier_at = new Date().toISOString();
          }
        }

        await serviceClient.from('international_order_items').update(updates).eq('id', item.id);
        updatedCount++;
      } catch (err) {
        console.error(`Failed to sync tracking for item ${item.id} with zinc_order_id ${item.zinc_order_id}:`, err);
      }
    }

    return new Response(JSON.stringify({ success: true, processed: activeItems.length, updated: updatedCount }), {
      headers: getCorsHeaders(req),
      status: 200
    });

  } catch (error: unknown) {
    return workerErrorResponse(error, getCorsHeaders(req));
  } finally {
    await lease?.release();
  }
});
