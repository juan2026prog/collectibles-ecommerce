import { enqueueMlSyncEvent } from "./mercadolibre.ts";
import { canTransitionOrder, canTransitionPayment, resolveOrderCapabilities, type OrderStatus, type PaymentStatus } from "./state-machine.ts";

export function orderSummary(
  order: any,
  isAuthorized: boolean = true,
  extra?: {
    reserved_until?: string | null;
    reservation_status?: string | null;
    payment_url?: string | null;
    items?: any[];
  }
) {
  if (!order) return null;

  const addr = order.shipping_address || {};
  const safeAddress = isAuthorized ? addr : {
    city: addr.city || null,
    department: addr.department || null,
    country: addr.country || "Uruguay",
    first_name: addr.first_name ? `${addr.first_name[0]}***` : null,
  };

  return {
    id: order.id,
    order_number: order.order_number || null,
    status: order.status,
    payment_status: order.payment_status,
    reconciliation_status: order.reconciliation_status || null,
    payment_processed_at: order.payment_processed_at || null,
    created_at: order.created_at || null,
    total_amount: order.total_amount,
    currency: order.currency || "UYU",
    payment_method: order.payment_method,
    customer_email: isAuthorized ? order.customer_email : (order.customer_email ? `${order.customer_email.split('@')[0].slice(0, 2)}***@${order.customer_email.split('@')[1]}` : null),
    customer_phone: isAuthorized ? order.customer_phone : null,
    shipping_address: safeAddress,
    payment_id: order.payment_id,
    reserved_until: extra?.reserved_until ?? null,
    reservation_status: extra?.reservation_status ?? null,
    payment_url: extra?.payment_url ?? null,
    items: extra?.items ?? undefined,
    capabilities: resolveOrderCapabilities(order, extra?.reservation_status),
  };
}

/**
 * Helper to record/execute a durable outbox job idempotently
 */
async function recordAndExecuteJob(
  supabaseClient: any,
  params: {
    orderId: string;
    suborderId?: string | null;
    jobType: string;
    eventId: string;
    payload?: Record<string, any>;
    executor: () => Promise<any>;
  }
) {
  const { orderId, suborderId, jobType, eventId, payload = {}, executor } = params;

  // 1. Try to query existing job with complete lease and execution fields
  const { data: existingJob, error: queryErr } = await supabaseClient
    .from("order_execution_jobs")
    .select("id, status, attempts, max_attempts, locked_at, locked_by")
    .eq("job_type", jobType)
    .eq("event_id", eventId)
    .maybeSingle();

  if (queryErr) {
    console.error(`[Outbox] Error querying job ${jobType} (${eventId}):`, queryErr.message);
    throw new Error(`DURABLE_OUTBOX_UNAVAILABLE: Failed to query job state: ${queryErr.message}`);
  }

  if (existingJob && existingJob.status === "COMPLETED") {
    console.log(`[Outbox] Job ${jobType} (${eventId}) already COMPLETED. Skipping.`);
    return existingJob;
  }

  // Check if job has already exhausted max_attempts
  if (existingJob && (existingJob.attempts || 0) >= (existingJob.max_attempts || 5) && existingJob.status === "FAILED") {
    console.warn(`[Outbox] Job ${jobType} (${eventId}) has exhausted maximum attempts (${existingJob.attempts}/${existingJob.max_attempts || 5}). Skipping invocation.`);
    return existingJob;
  }

  let jobId = existingJob?.id;
  const executionWorkerId = `direct-exec-${Math.random().toString(36).slice(2, 9)}`;
  const nowIso = new Date().toISOString();

  if (!jobId) {
    // Attempt atomic insertion with PROCESSING status and lease ownership
    const { data: inserted, error: insertErr } = await supabaseClient
      .from("order_execution_jobs")
      .insert({
        order_id: orderId,
        suborder_id: suborderId || null,
        job_type: jobType,
        event_id: eventId,
        status: "PROCESSING",
        payload,
        attempts: 1,
        max_attempts: 5,
        locked_by: executionWorkerId,
        locked_at: nowIso,
      })
      .select("id")
      .single();

    if (insertErr) {
      console.warn(`[Outbox] Job insert conflict or failure for ${jobType} (${eventId}):`, insertErr.message);
      // Re-query: If inserted concurrently by another worker, attempt atomic lease claim
      const { data: retryJob } = await supabaseClient
        .from("order_execution_jobs")
        .select("id, status, attempts, max_attempts, locked_at, locked_by")
        .eq("job_type", jobType)
        .eq("event_id", eventId)
        .maybeSingle();

      if (!retryJob) {
        throw new Error(`DURABLE_OUTBOX_UNAVAILABLE: Cannot guarantee idempotency for ${jobType}. Cause: ${insertErr.message}`);
      }

      if (retryJob.status === "COMPLETED") {
        console.log(`[Outbox] Job ${jobType} (${eventId}) completed concurrently. Skipping.`);
        return retryJob;
      }

      if ((retryJob.attempts || 0) >= (retryJob.max_attempts || 5) && retryJob.status === "FAILED") {
        console.warn(`[Outbox] Concurrently found job ${jobType} has exhausted attempts. Skipping.`);
        return retryJob;
      }

      // Check if lease is active
      const retryLockTime = retryJob.locked_at ? new Date(retryJob.locked_at).getTime() : 0;
      const isRetryLockActive = retryJob.status === "PROCESSING" && (Date.now() - retryLockTime) < 300000;
      if (isRetryLockActive) {
        console.log(`[Outbox] Job ${jobType} is actively held by ${retryJob.locked_by}. Skipping.`);
        return retryJob;
      }

      // Atomic conditional update to claim lease strictly on eligible states
      const expiredLockIso = new Date(Date.now() - 300000).toISOString();
      const nowFilterIso = new Date().toISOString();
      const maxAttRetry = retryJob.max_attempts || 5;

      const { data: claimedJob, error: claimErr } = await supabaseClient
        .from("order_execution_jobs")
        .update({
          status: "PROCESSING",
          attempts: (retryJob.attempts || 0) + 1,
          locked_by: executionWorkerId,
          locked_at: nowIso,
          updated_at: nowIso,
        })
        .eq("id", retryJob.id)
        .lt("attempts", maxAttRetry)
        .neq("status", "COMPLETED")
        .or(`and(status.in.(PENDING,RETRYING,FAILED),next_retry_at.lte.${nowFilterIso}),and(status.eq.PROCESSING,locked_at.lt.${expiredLockIso}),and(status.in.(PENDING,RETRYING),locked_at.is.null)`)
        .select("id")
        .maybeSingle();

      if (claimErr || !claimedJob) {
        console.log(`[Outbox] Could not atomically claim concurrent job ${jobType}. Skipping to prevent race.`);
        return retryJob;
      }

      jobId = claimedJob.id;
    } else {
      jobId = inserted?.id;
    }
  } else {
    // Job already existed: Check if currently processing and lock is active (< 300s)
    if (existingJob.status === "PROCESSING") {
      const lockTime = existingJob.locked_at ? new Date(existingJob.locked_at).getTime() : 0;
      const isLockActive = (Date.now() - lockTime) < 300000;
      if (isLockActive) {
        console.log(`[Outbox] Job ${jobType} (${eventId}) is actively PROCESSING by ${existingJob.locked_by || 'another worker'}. Skipping duplicate invocation.`);
        return existingJob;
      }
    }

    // Atomic conditional lease acquisition strictly on eligible states
    const expiredLockIso = new Date(Date.now() - 300000).toISOString();
    const nowFilterIso = new Date().toISOString();
    const maxAttExisting = existingJob.max_attempts || 5;

    const { data: claimedJob, error: updateErr } = await supabaseClient
      .from("order_execution_jobs")
      .update({
        status: "PROCESSING",
        attempts: (existingJob.attempts || 0) + 1,
        locked_by: executionWorkerId,
        locked_at: nowIso,
        updated_at: nowIso,
      })
      .eq("id", jobId)
      .lt("attempts", maxAttExisting)
      .neq("status", "COMPLETED")
      .or(`and(status.in.(PENDING,RETRYING,FAILED),next_retry_at.lte.${nowFilterIso}),and(status.eq.PROCESSING,locked_at.lt.${expiredLockIso}),and(status.in.(PENDING,RETRYING),locked_at.is.null)`)
      .select("id")
      .maybeSingle();

    if (updateErr || !claimedJob) {
      console.log(`[Outbox] Lost race to claim job ${jobId} (${jobType}). Skipping duplicate execution.`);
      return existingJob;
    }
  }

  // 2. Execute the downstream task
  try {
    const result = await executor();
    if (jobId) {
      await supabaseClient
        .from("order_execution_jobs")
        .update({
          status: "COMPLETED",
          processed_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          last_error: null,
          locked_by: null,
          locked_at: null,
        })
        .eq("id", jobId)
        .eq("locked_by", executionWorkerId);
    }
    return result;
  } catch (err: any) {
    console.error(`[Outbox] Error executing job ${jobType} (${eventId}):`, err);
    if (jobId) {
      await supabaseClient
        .from("order_execution_jobs")
        .update({
          status: "FAILED",
          last_error: err?.message || String(err),
          updated_at: new Date().toISOString(),
          locked_by: null,
          locked_at: null,
        })
        .eq("id", jobId)
        .eq("locked_by", executionWorkerId);
    }
  }
}

export async function triggerPostPaymentActions(
  supabaseClient: any,
  supabaseUrl: string,
  supabaseServiceRoleKey: string,
  orderId: string,
) {
  const functionHeaders = {
    "Content-Type": "application/json",
    "Authorization": `Bearer ${supabaseServiceRoleKey}`,
  };

  // 1. Enqueue ML Stock Sync Jobs
  const { data: orderItems } = await supabaseClient
    .from("order_items")
    .select("*")
    .eq("order_id", orderId);

  if (orderItems) {
    for (const item of orderItems) {
      if (item.variant_id) {
        await recordAndExecuteJob(supabaseClient, {
          orderId,
          jobType: "ml_stock_sync",
          eventId: `${orderId}_ml_sync_${item.variant_id}`,
          payload: { variant_id: item.variant_id },
          executor: async () => {
            await enqueueMlSyncEvent(supabaseClient, item.variant_id);
          },
        });
      }
    }
  }

  // 2. Enqueue Commissions Calculation Job
  await recordAndExecuteJob(supabaseClient, {
    orderId,
    jobType: "commissions_calc",
    eventId: `${orderId}_commissions`,
    payload: { order_id: orderId },
    executor: async () => {
      const res = await fetch(`${supabaseUrl}/functions/v1/calculate-commissions`, {
        method: "POST",
        headers: functionHeaders,
        body: JSON.stringify({ order_id: orderId }),
      });
      if (!res.ok) throw new Error(`Commissions HTTP ${res.status}: ${await res.text()}`);
    },
  });

  // 3. Post-payment shipment automation per suborder
  try {
    const { data: fullOrder } = await supabaseClient
      .from("orders")
      .select("*")
      .eq("id", orderId)
      .single();

    if (!fullOrder) throw new Error("Parent order not found");

    const { data: suborders } = await supabaseClient
      .from('order_suborders')
      .select('*')
      .eq('parent_order_id', orderId);

    // Fetch dynamic active shipping providers
    const { data: activeProviders } = await supabaseClient
      .from('shipping_providers')
      .select('code, is_active, status')
      .eq('is_active', true)
      .eq('status', 'active');

    const activeCodes = (activeProviders || []).map((p: any) => p.code);

    if (suborders) {
      for (const sub of suborders) {
        const method = (sub.shipping_method || "").toLowerCase();
        const provider = (sub.shipping_provider || "").toLowerCase();
        
        let resolvedCode = "";
        if (provider.includes("dac") || method.includes("dac")) resolvedCode = "dac";
        else if (provider.includes("logibot") || method.includes("logibot")) resolvedCode = "logibot";
        else if (provider.includes("soydelivery") || method.includes("soydelivery")) resolvedCode = "soydelivery";
        else if (provider.includes("ues") || method.includes("ues")) resolvedCode = "ues";
        else if (provider.includes("distrilogic") || method.includes("distrilogic")) resolvedCode = "distrilogic";
        
        if (resolvedCode && activeCodes.includes(resolvedCode)) {
          await recordAndExecuteJob(supabaseClient, {
            orderId,
            suborderId: sub.id,
            jobType: "shipping_creation",
            eventId: `${orderId}_shipping_${sub.id}_${resolvedCode}`,
            payload: { suborder_id: sub.id, provider: resolvedCode },
            executor: async () => {
              console.log(`[Post-Payment] Enqueueing shipment for suborder ${sub.suborder_number} (${sub.id}) using ${resolvedCode}`);

              const addr = fullOrder.shipping_address || {};
              const customerName = `${addr.first_name || ''} ${addr.last_name || ''}`.trim() || 'Cliente';
              const customerPhone = fullOrder.customer_phone || addr.phone || '';
              const customerAddress = addr.street || '';
              const customerCity = addr.city || '';
              const customerDepartment = addr.department || '';
              
              let labelType = 'courier';
              if (resolvedCode === 'soydelivery' || resolvedCode === 'logibot') {
                labelType = 'flex';
              }

              // Check if shipment already created for this suborder
              const { data: existingShip } = await supabaseClient
                .from('shipments')
                .select('id')
                .eq('suborder_id', sub.id)
                .maybeSingle();

              let shipmentId = existingShip?.id;
              if (!shipmentId) {
                const resolvedSuborderWeight =
                  Number(sub.confirmed_package_weight_kg) > 0
                    ? Number(sub.confirmed_package_weight_kg)
                    : Number(sub.package_weight) > 0
                    ? Number(sub.package_weight)
                    : Number(sub.dac_classification_snapshot?.total_weight_kg) > 0
                    ? Number(sub.dac_classification_snapshot.total_weight_kg)
                    : Number(sub.vendor_policy_snapshot?.dac_classification?.total_weight_kg) > 0
                    ? Number(sub.vendor_policy_snapshot.dac_classification.total_weight_kg)
                    : 1.0;
                const resolvedSuborderPkgQty =
                  Number(sub.dac_classification_snapshot?.paquetes_ampara) >= 1
                    ? Number(sub.dac_classification_snapshot.paquetes_ampara)
                    : Number(sub.vendor_policy_snapshot?.dac_classification?.paquetes_ampara) >= 1
                    ? Number(sub.vendor_policy_snapshot.dac_classification.paquetes_ampara)
                    : 1;
                const normalizedInternalRef = String(sub.suborder_number || '').startsWith('COL-')
                  ? String(sub.suborder_number)
                  : `COL-${sub.suborder_number}`;

                const { data: createdShip, error: createErr } = await supabaseClient
                  .from('shipments')
                  .insert({
                    order_id: orderId,
                    suborder_id: sub.id,
                    vendor_id: sub.vendor_id ?? null,
                    provider_key: resolvedCode,
                    external_id: resolvedCode === 'logibot' ? `collectibles-suborder-${sub.id}` : null,
                    tracking_code: null,
                    internal_reference: normalizedInternalRef,
                    shipping_status: 'queued',
                    customer_name: customerName,
                    customer_phone: customerPhone,
                    customer_address: customerAddress,
                    customer_city: customerCity,
                    customer_department: customerDepartment,
                    package_weight: resolvedSuborderWeight,
                    package_quantity: resolvedSuborderPkgQty,
                    barcode_value: normalizedInternalRef,
                    qr_value: normalizedInternalRef,
                    label_type: labelType,
                    label_version: 1,
                    label_generated_at: new Date().toISOString()
                  })
                  .select()
                  .single();

                if (createErr || !createdShip) {
                  throw new Error(`Failed to create shipment row: ${createErr?.message}`);
                }
                shipmentId = createdShip.id;

                await supabaseClient.from('shipment_events').insert({
                  shipment_id: shipmentId,
                  event_type: 'queued',
                  description: `Envío encolado para registro automático en ${resolvedCode.toUpperCase()}`,
                  provider_status: 'queued'
                });
              }

              // Insert into shipping_queue if not exists
              const { data: existingQueue } = await supabaseClient
                .from('shipping_queue')
                .select('id')
                .eq('shipment_id', shipmentId)
                .maybeSingle();

              if (!existingQueue) {
                const { error: queueErr } = await supabaseClient
                  .from('shipping_queue')
                  .insert({
                    shipment_id: shipmentId,
                    provider_code: resolvedCode,
                    action: 'create_shipment',
                    priority: 0,
                    attempts: 0,
                    status: 'queued',
                    next_attempt_at: new Date().toISOString()
                  });

                if (queueErr) {
                  throw new Error(`Failed to insert queue item: ${queueErr.message}`);
                }
              }

              // Trigger shipping-worker immediately post-payment (non-blocking; pg_cron provides recovery)
              const runtimeUrl = Deno.env.get("SUPABASE_URL") || "";
              const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
              if (runtimeUrl && serviceKey) {
                await fetch(`${runtimeUrl}/functions/v1/shipping-worker`, {
                  method: "POST",
                  headers: {
                    "Content-Type": "application/json",
                    "Authorization": `Bearer ${serviceKey}`,
                  },
                  body: JSON.stringify({ trigger: "post_payment", order_id: orderId }),
                  signal: AbortSignal.timeout(4000),
                }).catch((trigErr: any) => {
                  console.warn("[Post-Payment] shipping-worker immediate trigger deferred to cron:", trigErr?.message);
                });
              }
            },
          });
        }
      }
    }
  } catch (err: any) {
    console.error("[Post-Payment] Suborder shipment triggers failed:", err);
  }

  // 4. Enqueue Transactional Confirmation Email
  await recordAndExecuteJob(supabaseClient, {
    orderId,
    jobType: "email_notification",
    eventId: `${orderId}_email_confirmed`,
    payload: { order_id: orderId },
    executor: async () => {
      const { data: fullOrder } = await supabaseClient
        .from("orders")
        .select("*")
        .eq("id", orderId)
        .single();

      if (fullOrder) {
        const res = await fetch(`${supabaseUrl}/functions/v1/transactional-emails`, {
          method: "POST",
          headers: functionHeaders,
          body: JSON.stringify({
            type: "UPDATE",
            table: "orders",
            record: fullOrder,
            old_record: { ...fullOrder, status: "pending" },
          }),
        });
        if (!res.ok) throw new Error(`Email HTTP ${res.status}: ${await res.text()}`);
      }
    },
  });

  // 5. Trigger Zinc verification and automatic purchase for international items
  await recordAndExecuteJob(supabaseClient, {
    orderId,
    jobType: "zinc_fulfillment",
    eventId: `${orderId}_zinc_verify`,
    payload: { order_id: orderId },
    executor: async () => {
      await triggerZincVerificationIfNeeded(supabaseClient, supabaseUrl, supabaseServiceRoleKey, orderId);
    },
  });
}

export async function finalizeOrderIfNeeded(
  supabaseClient: any,
  supabaseUrl: string,
  supabaseServiceRoleKey: string,
  orderId: string,
  paymentId?: string,
) {
  const { data: currentOrder, error } = await supabaseClient
    .from("orders")
    .select("*")
    .eq("id", orderId)
    .single();

  if (error || !currentOrder) {
    throw new Error("No se encontro la orden a confirmar.");
  }

  // If order was already confirmed and has payment_processed_at, verify if suborders or post-payment
  // actions need recovery (idempotent reconciliation) before short-circuiting.
  if (currentOrder.payment_processed_at) {
    const { data: pendingSuborders } = await supabaseClient
      .from('order_suborders')
      .select('id')
      .eq('parent_order_id', orderId)
      .eq('status', 'pending');

    if (!pendingSuborders || pendingSuborders.length === 0) {
      return currentOrder;
    }
    console.info(`[order-payments] Order ${orderId} has payment_processed_at but pending suborders; executing idempotent suborder recovery.`);
  }

  // Retrieve payment details to extract fee if available
  let totalPaymentFee = 0;
  try {
    const { data: payRecord } = await supabaseClient
      .from('payments')
      .select('*')
      .eq('order_id', orderId)
      .eq('status', 'approved')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (payRecord) {
      const rawResponse = payRecord.raw_response || {};
      totalPaymentFee = rawResponse.fee_amount || rawResponse.fee || rawResponse.charge_fee || 0;
      if (totalPaymentFee === 0 && rawResponse.net_received_amount) {
        totalPaymentFee = Number(payRecord.amount) - Number(rawResponse.net_received_amount);
      }
      if (totalPaymentFee === 0 && rawResponse.fee_details) {
        totalPaymentFee = rawResponse.fee_details.reduce((sum: number, fee: any) => sum + fee.amount, 0);
      }
    }
  } catch (e) {
    console.warn("Could not retrieve payment record for fee share calculation:", e);
  }

  const { data: confirmResult, error: confirmError } = await supabaseClient.rpc("confirm_payment_atomic", {
    p_order_id: orderId,
    p_payment_provider: currentOrder.payment_method,
    p_payment_ref: paymentId || currentOrder.payment_id || "UNKNOWN",
  });

  if (confirmError) {
    console.error("confirm_payment_atomic failed:", confirmError);
    throw new Error(confirmError.message || "No se pudo confirmar el pago de la orden.");
  }

  // Strict check on business outcome: if stock was exhausted on late approval or confirmation failed,
  // halt confirmation immediately. DO NOT update total_payment_fee, suborders, or trigger post-payment actions!
  if (!confirmResult || confirmResult.success !== true) {
    console.error("confirm_payment_atomic business rejection:", confirmResult);
    const errorCode = confirmResult?.code || "ORDER_CONFIRMATION_REJECTED";
    const errorMessage = confirmResult?.error || "El pedido no pudo confirmarse debido a una discrepancia de stock o inventario.";
    const businessError = new Error(errorMessage) as any;
    businessError.code = errorCode;
    businessError.details = confirmResult;
    throw businessError;
  }

  // Update total_payment_fee on orders
  const { data: updatedOrder, error: updateError } = await supabaseClient
    .from("orders")
    .update({
      total_payment_fee: totalPaymentFee,
    })
    .eq("id", orderId)
    .select("*")
    .single();

  if (updateError || !updatedOrder) {
    throw new Error(updateError?.message || "No se pudo recuperar la orden actualizada.");
  }

  // Update order suborders
  const { data: suborders } = await supabaseClient
    .from('order_suborders')
    .select('*')
    .eq('parent_order_id', orderId);

  const orderTotal = Number(updatedOrder.total_amount);

  if (suborders) {
    for (const sub of suborders) {
      const suborderTotal = Number(sub.product_subtotal) + Number(sub.shipping_cost) - Number(sub.discount_total);
      const feeShare = orderTotal > 0 ? (totalPaymentFee * suborderTotal / orderTotal) : 0;
      const creditShippingToVendor = sub.shipping_paid_by !== 'collectibles';
      const vendorNetAmount =
        Number(sub.product_subtotal) +
        (creditShippingToVendor ? Number(sub.shipping_cost) : 0) -
        Number(sub.marketplace_fee) -
        feeShare;

      await supabaseClient
        .from('order_suborders')
        .update({
          status: 'confirmed',
          payment_fee_share: feeShare,
          vendor_net_amount: vendorNetAmount,
          updated_at: new Date().toISOString()
        })
        .eq('id', sub.id);
    }
  }

  await triggerPostPaymentActions(supabaseClient, supabaseUrl, supabaseServiceRoleKey, orderId);
  return updatedOrder;
}

export async function triggerZincVerificationIfNeeded(
  supabaseClient: any,
  supabaseUrl: string,
  serviceRoleKey: string,
  orderId: string
) {
  try {
    // 1. Check if the order has international items
    const { data: orderItems, error: itemsErr } = await supabaseClient
      .from("order_items")
      .select("id, product_id")
      .eq("order_id", orderId);

    if (itemsErr || !orderItems || orderItems.length === 0) return;

    const itemIds = orderItems.map((i: any) => i.id);
    const productIds = orderItems.map((i: any) => i.product_id).filter(Boolean);

    let hasIntlItems = false;
    if (productIds.length > 0) {
      const { data: intlProducts } = await supabaseClient
        .from("international_products")
        .select("id")
        .in("id", productIds);
      if (intlProducts && intlProducts.length > 0) {
        hasIntlItems = true;
      }
    }

    if (!hasIntlItems && itemIds.length > 0) {
      const { data: intlOrderItems } = await supabaseClient
        .from("international_order_items")
        .select("id")
        .in("order_item_id", itemIds);
      if (intlOrderItems && intlOrderItems.length > 0) {
        hasIntlItems = true;
      }
    }

    if (!hasIntlItems) {
      console.log(`[Zinc Trigger] Order ${orderId} does not contain international products. Skipping.`);
      return;
    }

    console.log(`[Zinc Trigger] Order ${orderId} has international products. Committing capacity and invoking verification...`);

    // Commit reserved capacity for this order
    try {
      await supabaseClient.rpc('commit_international_capacity', { p_order_id: orderId });
    } catch (commitCapErr) {
      console.warn(`[Zinc Trigger] Error committing international capacity for order ${orderId}:`, commitCapErr);
    }

    const functionHeaders = {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${serviceRoleKey}`,
    };

    const url = `${supabaseUrl}/functions/v1/zinc-verify-after-payment`;
    const res = await fetch(url, {
      method: "POST",
      headers: functionHeaders,
      body: JSON.stringify({ order_id: orderId, is_auto: true }),
    });

    if (!res.ok) {
      const errText = await res.text();
      console.error(`[Zinc Trigger] failed for order ${orderId}:`, errText);
      throw new Error(`Zinc HTTP ${res.status}: ${errText}`);
    } else {
      console.log(`[Zinc Trigger] successfully invoked for order ${orderId}`);
    }
  } catch (err: any) {
    console.error(`[Zinc Trigger] error:`, err);
    throw err;
  }
}
