import { useState } from 'react';
import { supabase } from '../../lib/supabase';

type RecoveryResult = { claimed?: number; challenge?: string; error?: string };
type CheckoutProof = { order_id: string; order_token: string };
const ORDER_TOKEN_KEY = /^order_token_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

export function readStoredCheckoutProofs(storage: Pick<Storage, 'length' | 'key' | 'getItem'>): CheckoutProof[] {
  const tokens: CheckoutProof[] = [];
  for (let i = storage.length - 1; i >= 0 && tokens.length < 12; i--) {
    const key = storage.key(i);
    const match = key?.match(ORDER_TOKEN_KEY);
    if (!key || !match) continue;
    const value = storage.getItem(key);
    if (value && /^[a-f0-9]{32}$/i.test(value)) tokens.push({ order_id: match[1], order_token: value });
  }
  return tokens;
}
async function recover(body: Record<string, unknown>): Promise<RecoveryResult> {
  const { data, error } = await supabase.functions.invoke<RecoveryResult>('guest-order-recovery', { body });
  if (error) {
    let message = 'No pudimos recuperar tus pedidos. Reintentá más tarde.';
    try {
      if (error.context instanceof Response) {
        const response = await error.context.json();
        if (typeof response?.error === 'string') message = response.error;
      }
    } catch { /* keep the safe generic message */ }
    throw new Error(message);
  }
  if (!data || data.error) throw new Error(data?.error || 'No pudimos recuperar tus pedidos.');
  return data;
}

export async function claimStoredGuestOrders() {
  let tokens: CheckoutProof[] = [];
  try { tokens = readStoredCheckoutProofs(window.sessionStorage); } catch { return; }
  if (tokens.length) await recover({ action: 'claim_checkout_tokens', tokens });
}

export function GuestOrderRecovery({ email, onRecovered }: { email: string; onRecovered: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [challenge, setChallenge] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  if (!email) return null;

  const requestCode = async () => {
    if (busy) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const result = await recover({ action: 'request_code' });
      if (!result.challenge) throw new Error('No se pudo iniciar la recuperación.');
      setChallenge(result.challenge); setCode('');
      setNotice('Te enviamos un código de 8 dígitos. Revisá tu correo y la carpeta de spam.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No pudimos enviar el código.');
    } finally { setBusy(false); }
  };
  const confirm = async () => {
    if (busy || !/^\d{8}$/.test(code)) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const result = await recover({ action: 'confirm_code', challenge, code });
      const linked = Number(result.claimed || 0);
      setChallenge(''); setCode('');
      setNotice(linked > 0
        ? (linked === 1 ? 'Vinculamos tu pedido a esta cuenta.' : 'Vinculamos '+linked+' pedidos a esta cuenta.')
        : 'No encontramos compras adicionales con este correo. Si usaste otro correo, contactanos.');
      await onRecovered();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No pudimos verificar el código.');
    } finally { setBusy(false); }
  };

  return (
    <section className="rounded-2xl border border-white/10 bg-white/5 p-4 text-sm" aria-label="Recuperar pedidos anteriores">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="font-bold text-white">¿Compraste como invitado?</p>
          <p className="text-xs text-slate-400">Vinculá las compras que hiciste con el mismo correo antes de iniciar sesión.</p>
        </div>
        <button type="button" onClick={() => setOpen(!open)} aria-expanded={open}
          className="px-4 py-2 rounded-xl bg-primary-500/15 text-primary-300 border border-primary-500/30 font-bold text-xs">
          {open ? 'Cerrar' : 'Recuperar pedidos anteriores'}
        </button>
      </div>
      {open && (
        <div className="mt-4 space-y-3 border-t border-white/10 pt-4">
          <p className="text-xs text-slate-300">Por seguridad, confirmá que tenés acceso a <b className="break-all">{email}</b>. No necesitás ingresar datos de pago.</p>
          {challenge ? (
            <form onSubmit={(event) => { event.preventDefault(); void confirm(); }} className="flex flex-wrap items-end gap-2">
              <label className="space-y-1 text-xs text-slate-300">Código de 8 dígitos
                <input aria-label="Código de recuperación" inputMode="numeric" autoComplete="one-time-code" maxLength={8} value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0,8))}
                  className="block w-40 rounded-lg border border-white/20 bg-black/30 px-3 py-2 text-white font-mono tracking-wider" />
              </label>
              <button type="submit" disabled={busy || code.length !== 8} className="px-4 py-2 rounded-xl bg-[#f00856] text-white font-bold text-xs disabled:opacity-50">{busy ? 'Verificando...' : 'Verificar y recuperar'}</button>
              <button type="button" disabled={busy} onClick={requestCode} className="px-3 py-2 rounded-xl text-xs text-slate-300 disabled:opacity-50">Solicitar otro código</button>
            </form>
          ) : (
            <button type="button" disabled={busy} onClick={requestCode} className="px-4 py-2 rounded-xl bg-[#f00856] text-white font-bold text-xs disabled:opacity-50">{busy ? 'Enviando...' : 'Enviar código al correo'}</button>
          )}
          {notice && <p role="status" className="text-xs text-emerald-300">{notice}</p>}
          {error && <p role="alert" className="text-xs text-rose-300">{error}</p>}
        </div>
      )}
    </section>
  );
}
