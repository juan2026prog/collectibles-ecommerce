-- Explicit, one-time recovery plans for historical vendor suspensions.
-- No plan is created by this migration; activation restores only an administrator-approved plan.
CREATE TABLE IF NOT EXISTS vendor_lifecycle_private.vendor_activation_recovery (
  vendor_id uuid PRIMARY KEY REFERENCES public.vendors(id) ON DELETE CASCADE,
  store_id uuid NOT NULL REFERENCES public.vendor_stores(id),
  expected_store_status text NOT NULL CHECK (expected_store_status = 'suspended'),
  product_states jsonb NOT NULL CHECK (jsonb_typeof(product_states) = 'array' AND jsonb_array_length(product_states) > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  applied_at timestamptz
);
ALTER TABLE vendor_lifecycle_private.vendor_activation_recovery ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON vendor_lifecycle_private.vendor_activation_recovery FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION vendor_lifecycle_private.restore_vendor_activation_plan()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE plan vendor_lifecycle_private.vendor_activation_recovery%ROWTYPE;
DECLARE changed integer;
BEGIN
  IF NEW.status IS DISTINCT FROM 'active' OR OLD.status IS NOT DISTINCT FROM 'active' THEN RETURN NEW; END IF;
  SELECT * INTO plan FROM vendor_lifecycle_private.vendor_activation_recovery
    WHERE vendor_id=NEW.id AND applied_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN NEW; END IF;
  IF auth.uid() IS NULL OR NOT EXISTS (SELECT 1 FROM public.profiles WHERE id=auth.uid() AND is_admin IS TRUE) THEN
    RAISE EXCEPTION 'Solo administradores pueden aplicar una recuperación de suspensión.' USING ERRCODE='42501';
  END IF;
  -- The plan explicitly includes the store, unlike normal vendor-only activation.
  UPDATE public.vendor_stores SET status='active'
    WHERE id=plan.store_id AND vendor_id=NEW.id AND status=plan.expected_store_status;
  IF NOT FOUND THEN RAISE EXCEPTION 'La tienda cambió desde que se preparó la recuperación. Revisar antes de activar.'; END IF;
  -- Compare the state captured at suspension; avoid overwriting intervening edits.
  UPDATE public.products p SET status=r.restore_status,is_active=r.restore_active
    FROM jsonb_to_recordset(plan.product_states) AS r(id uuid,expected_status text,expected_active boolean,expected_updated_at timestamptz,restore_status text,restore_active boolean)
    WHERE p.id=r.id AND p.vendor_id=NEW.id AND p.vendor_store_id=plan.store_id
      AND p.status IS NOT DISTINCT FROM r.expected_status
      AND p.is_active IS NOT DISTINCT FROM r.expected_active
      AND p.updated_at IS NOT DISTINCT FROM r.expected_updated_at;
  GET DIAGNOSTICS changed=ROW_COUNT;
  IF changed <> jsonb_array_length(plan.product_states) THEN
    RAISE EXCEPTION 'La recuperación esperaba % productos; % siguen en el estado registrado. Revisar antes de activar.', jsonb_array_length(plan.product_states),changed;
  END IF;
  UPDATE vendor_lifecycle_private.vendor_activation_recovery SET applied_at=now() WHERE vendor_id=NEW.id;
  INSERT INTO public.audit_logs(user_id,action,table_name,record_id,old_data,new_data)
    VALUES(auth.uid(),'VENDOR_LEGACY_RECOVERY','vendors',NEW.id::text,
      jsonb_build_object('status',OLD.status,'store_status',plan.expected_store_status),
      jsonb_build_object('status',NEW.status,'store_status','active','store_id',plan.store_id,'restored_products',changed));
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION vendor_lifecycle_private.restore_vendor_activation_plan() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER zz_restore_vendor_activation_plan AFTER UPDATE OF status ON public.vendors
FOR EACH ROW WHEN (NEW.status = 'active' AND OLD.status IS DISTINCT FROM 'active')
EXECUTE FUNCTION vendor_lifecycle_private.restore_vendor_activation_plan();
