const SANDBOX_ALLOWED_HOSTS = new Set([
  "checkout-sbx.dlocalgo.com",
  "pay-sbx.dlocalgo.com",
  "api-sbx.dlocalgo.com",
]);

const PRODUCTION_ALLOWED_HOSTS = new Set([
  "checkout.dlocalgo.com",
  "pay.dlocalgo.com",
  "api.dlocalgo.com",
]);

export function validateDlocalCheckoutUrl(rawUrl: string, isSandbox: boolean): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error("dLocal Go devolvió una URL de checkout malformada.");
  }

  if (parsed.protocol !== "https:") {
    throw new Error("dLocal Go devolvió una URL de checkout insegura (se requiere HTTPS).");
  }

  const allowedHosts = isSandbox ? SANDBOX_ALLOWED_HOSTS : PRODUCTION_ALLOWED_HOSTS;
  const host = parsed.hostname.toLowerCase();
  if (!allowedHosts.has(host)) {
    throw new Error(
      `dLocal Go devolvió una URL de un host no autorizado para ${isSandbox ? "sandbox" : "producción"}: ${host}`
    );
  }

  return parsed.toString();
}

export function extractDlocalCheckoutUrl(
  result: Record<string, unknown> | null | undefined,
  isSandbox: boolean
): { checkoutUrl: string; paymentId: string | null } | null {
  if (!result || typeof result !== "object") return null;

  const paymentId = typeof result.id === "string" && result.id.trim() ? result.id.trim() : null;
  const candidate = [result.redirect_url, result.checkout_url, result.link, result.url].find(
    (v): v is string => typeof v === "string" && v.trim().length > 0
  );

  if (candidate) {
    return {
      checkoutUrl: validateDlocalCheckoutUrl(candidate, isSandbox),
      paymentId,
    };
  }

  if (paymentId) {
    const base = isSandbox ? "https://checkout-sbx.dlocalgo.com" : "https://checkout.dlocalgo.com";
    return {
      checkoutUrl: validateDlocalCheckoutUrl(`${base}/collect/${encodeURIComponent(paymentId)}`, isSandbox),
      paymentId,
    };
  }

  return null;
}

export function parseDlocalApiResponse(
  httpOk: boolean,
  status: number,
  rawText: string
): { data: Record<string, unknown>; errorMessage: string | null } {
  let parsed: Record<string, unknown> = {};
  if (rawText && rawText.trim().length > 0) {
    try {
      const json = JSON.parse(rawText);
      if (json && typeof json === "object") {
        parsed = json as Record<string, unknown>;
      }
    } catch {
      if (!httpOk) {
        return {
          data: {},
          errorMessage: `dLocal Go Error (${status}): ${rawText.slice(0, 200)}`,
        };
      }
      throw new Error(`dLocal Go devolvió una respuesta no JSON (HTTP ${status}).`);
    }
  }

  if (!httpOk || parsed.errorCode || (typeof parsed.error === "string" && parsed.error.length > 0)) {
    const code = parsed.errorCode || status;
    const msg =
      (typeof parsed.errorMessage === "string" && parsed.errorMessage) ||
      (typeof parsed.message === "string" && parsed.message) ||
      (typeof parsed.error === "string" && parsed.error) ||
      JSON.stringify(parsed);
    return {
      data: parsed,
      errorMessage: `dLocal Go Error (${code}): ${msg}`,
    };
  }

  return { data: parsed, errorMessage: null };
}
