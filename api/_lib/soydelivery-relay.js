// ==============================================================================
// COLLECTIBLES 2026 — SOYDELIVERY TLS/CONNECT RELAY (NODE.JS OPENSSL)
// Path: /api/soydelivery-relay.js
// Purpose: Bridges Deno rustls -> IIS 8.5 TLS 1.2 CBC (os error 104) safely
//          with strict HMAC-SHA256 authentication and path allowlisting.
// ==============================================================================

import crypto from 'node:crypto';

const ALLOWED_PATHS = new Set(['/sdws_autenticar', '/awsnuevopedido1']);
const PROD_BASE = 'https://soydelivery.com.uy/rest';
const UAT_BASE = 'http://testing.soydelivery.com.uy/rest';

function getRelaySecret() {
  return (
    process.env.SOYDELIVERY_RELAY_SECRET ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    ''
  ).trim();
}

function timingSafeEqualHex(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
  } catch {
    return false;
  }
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  }

  const secret = getRelaySecret();
  if (!secret) {
    return res.status(503).json({ ok: false, error: 'Relay secret not configured' });
  }

  const timestamp = String(req.headers['x-relay-timestamp'] || '').trim();
  const signature = String(req.headers['x-relay-signature'] || '').trim();
  const tsNum = Number(timestamp);

  if (!timestamp || !signature || !Number.isFinite(tsNum) || Math.abs(Date.now() - tsNum) > 120_000) {
    return res.status(401).json({ ok: false, error: 'Invalid or expired relay timestamp' });
  }

  const rawBody = typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {});
  const expectedSig = crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${rawBody}`)
    .digest('hex');

  if (!timingSafeEqualHex(signature, expectedSig)) {
    return res.status(401).json({ ok: false, error: 'Invalid relay signature' });
  }

  let parsedBody;
  try {
    parsedBody = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
  } catch {
    return res.status(400).json({ ok: false, error: 'Invalid JSON body' });
  }

  const { path, payload, authorization, isSandbox } = parsedBody;
  if (!ALLOWED_PATHS.has(path)) {
    return res.status(400).json({ ok: false, error: 'Disallowed SoyDelivery endpoint path' });
  }

  const baseUrl = isSandbox ? UAT_BASE : PROD_BASE;
  const targetUrl = `${baseUrl}${path}`;

  const headers = {
    'Content-Type': 'application/json',
    'Connection': 'close',
  };
  if (authorization && typeof authorization === 'string') {
    headers['Authorization'] = authorization;
  }

  try {
    const upstream = await fetch(targetUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload || {}),
      signal: AbortSignal.timeout(15_000),
    });

    const text = await upstream.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = { raw: text };
    }

    return res.status(200).json({
      ok: upstream.ok,
      status: upstream.status,
      data: json,
    });
  } catch (err) {
    return res.status(502).json({
      ok: false,
      status: 502,
      error: err?.message || 'SoyDelivery upstream connection failed',
    });
  }
}
