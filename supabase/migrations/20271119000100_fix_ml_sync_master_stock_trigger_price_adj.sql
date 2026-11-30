-- Fix latent bug in ml_sync_master_stock_on_update() where product_variants
-- uses price_adjustment (not price), which caused ERROR 42703 on UPDATE.

CREATE OR REPLACE FUNCTION ml_sync_master_stock_on_update()
RETURNS TRIGGER AS $$
DECLARE
    v_link RECORD;
    v_changed_fields JSONB := '{}'::jsonb;
BEGIN
    -- Anti-Loop: If skip flag is true, reset it and do not sync back to ML
    IF NEW.skip_ml_sync = true THEN
        NEW.skip_ml_sync := false;
        RETURN NEW;
    END IF;

    IF NEW.inventory_count IS DISTINCT FROM OLD.inventory_count THEN
        v_changed_fields := v_changed_fields || jsonb_build_object('inventory_count', NEW.inventory_count);
    END IF;

    IF NEW.price_adjustment IS DISTINCT FROM OLD.price_adjustment THEN
        v_changed_fields := v_changed_fields || jsonb_build_object('price_adjustment', NEW.price_adjustment);
    END IF;

    IF v_changed_fields <> '{}'::jsonb THEN
        FOR v_link IN
            SELECT * FROM public.ml_catalog_links
            WHERE variant_id = NEW.id
              AND vendor_product_variant_id IS NULL
        LOOP
            IF (v_changed_fields ? 'inventory_count' AND v_link.sync_stock = true) OR
               (v_changed_fields ? 'price_adjustment' AND v_link.sync_price = true) THEN
                INSERT INTO public.ml_sync_queue (
                    product_id,
                    variant_id,
                    ml_item_id,
                    seller_id,
                    action,
                    payload,
                    status,
                    retry_count
                ) VALUES (
                    v_link.product_id,
                    v_link.variant_id,
                    v_link.ml_item_id,
                    v_link.seller_id,
                    'sync_to_ml',
                    v_changed_fields,
                    'pending',
                    0
                );
            END IF;
        END LOOP;
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;
