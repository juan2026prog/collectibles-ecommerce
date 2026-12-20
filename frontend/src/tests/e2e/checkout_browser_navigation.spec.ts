import { test, expect, type Page } from '@playwright/test';

const orderId = '55555555-5555-4555-8555-555555555505';
const markerKey = 'collectibles_checkout_handoff_v1';
const baseURL = 'http://localhost:5173';
const gateway = 'https://gateway.example.test';
const cors = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': '*',
};
const accountId = '44444444-4444-4444-8444-444444444444';
const accountEmail = 'qa@example.test';
const authStorageKey = 'sb-placeholder-auth-token';
const qaUser = { id: accountId, email: accountEmail, aud: 'authenticated', role: 'authenticated', app_metadata: { provider: 'email', providers: ['email'] }, user_metadata: {}, created_at: '2026-01-01T00:00:00Z', is_anonymous: false };
const makeQaSession = () => {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const encoded = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
  return { access_token: encoded({alg:'HS256',typ:'JWT'})+'.'+encoded({sub:accountId,email:accountEmail,role:'authenticated',exp,aud:'authenticated'})+'.fixture', token_type:'bearer', refresh_token:'fixture-refresh-token',expires_in:3600,expires_at:exp,user:qaUser };
};
const cart = [{ product_id: 'qa-product', variant_id: 'qa-variant', title: 'Producto QA', price: 5, currency: 'UYU', quantity: 1 }];

async function fixture(page: Page, provider: string, authenticated = true) {
  let statusReads = 0;
  let newOrders = 0;
  let newPayments = 0;
  let resumes = 0;
  let closures = 0;
  let currentProvider = provider;
  let activeOrderId = orderId;
  let recoveryBlocked = false;
  let releasePayment!: () => void;
  const paymentGate = new Promise<void>(resolve => { releasePayment = resolve; });
  // Use the real Checkout component and real browser navigation, but stub all
  // external services. No credentials or production resources are accessed.
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === baseURL) return route.continue();
    if (url.origin === gateway) return route.fulfill({ contentType: 'text/html', body: '<h1>Pasarela de prueba</h1>' });
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const json = (value: unknown) => route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify(value) });
    if (url.pathname.endsWith('/auth/v1/user')) return json(qaUser);
    if (url.pathname.endsWith('/get-order-status')) {
      statusReads++;
      return json({ order: { id: activeOrderId, status: 'awaiting_payment', payment_method: currentProvider, payment_status: 'redirected', capabilities: { scenario: 'not_paid', can_retry_payment: true, can_switch_gateway: true } } });
    }
    if (url.pathname.endsWith('/create-order')) {
      if (request.postDataJSON().checkout_account_id !== accountId || !request.headers()['authorization']?.includes('.fixture')) {
        return route.fulfill({status:401,headers:cors,json:{error:'CHECKOUT_AUTH_REQUIRED'}});
      }
      newOrders++;
      currentProvider = request.postDataJSON().payment_method;
      activeOrderId = newOrders === 1 ? orderId : '55555555-5555-4555-8555-555555555506';
      return json({ success: true, order: { id: activeOrderId, total_amount: 5, payment_method: currentProvider, currency: 'UYU' }, order_token: 'fixture-order-token' });
    }
    if (/\/(create-payment|create-handy-payment)$/.test(url.pathname)) {
      const body = request.postDataJSON();
      if (body.recovery_action === 'resume' || body.recovery_action === 'close') {
        if (body.recovery_action === 'resume') resumes++; else closures++;
        if (recoveryBlocked) return route.fulfill({ status:409,headers:cors,json:{error:'Pago en verificación',code:'PAYMENT_EXISTS_OR_UNVERIFIED'} });
        if (body.recovery_action === 'close') return json({closed:true});
        return json({checkout_url:gateway+'/mercadopago',recovered:true});
      }
      newPayments++;
      await paymentGate;
      return json({ url: gateway + '/' + currentProvider, payment_url: gateway + '/' + currentProvider, checkout_url: gateway + '/' + currentProvider });
    }
    if (url.pathname.endsWith('/rpc/get_public_payment_providers')) {
      return json([{ provider_key: 'handy', is_active: true, display_name: 'Handy', environment: 'testing' }]);
    }
    if (url.pathname.includes('/site_settings')) {
      return json([{ key: 'payments_mercadopago_enabled', value: 'true' }, { key: 'payments_dlocal_go_enabled', value: 'true' }, { key: 'payments_paypal_enabled', value: 'false' }]);
    }
    return json([]);
  });
  await page.addInitScript(({items, account, storageKey}) => {
    if (location.origin !== 'http://localhost:5173') return;
    if (!localStorage.getItem('cart')) localStorage.setItem('cart', JSON.stringify(items));
    if (account && !localStorage.getItem(storageKey)) localStorage.setItem(storageKey, JSON.stringify(account));
    sessionStorage.setItem('geoip_detected', 'true');
  }, {items:cart, account:authenticated ? makeQaSession() : null, storageKey:authStorageKey});
  return { counts: () => ({ statusReads, newOrders, newPayments, resumes, closures }), releasePayment, blockRecovery: () => { recoveryBlocked = true; } };
}

test.describe('checkout browser back/forward recovery', () => {
  for (const provider of ['mercadopago', 'handy', 'dlocalgo']) {
    test(provider + ': real checkout submission and browser history', async ({ page }, testInfo) => {
      const f = await fixture(page, provider);
      await page.goto('/checkout');
      const step = page.locator('.checkout-step-content');
      await step.locator('input[type=email]').fill('qa@example.test');
      await step.locator('input[required]').nth(1).fill('QA');
      await step.locator('input[required]').nth(2).fill('Comprador');
      await step.locator('#shipping-phone input').fill('099123456');
      await step.getByRole('button', { name: 'Continuar' }).click();
      await expect(step.getByText('¿Cómo querés recibir tu pedido?', { exact: true })).toBeVisible();
      // The platform package defaults to local pickup (no delivery charge).
      await expect(step.getByText('Retiro en local', { exact: true }).first()).toBeVisible();
      await step.getByText('Retiro en local', { exact: true }).first().click();
      await step.getByRole('button', { name: 'Continuar' }).click();
      const method = provider === 'handy' ? 'Handy Pago Directo' :
        provider === 'dlocalgo' ? 'Tarjetas y Redes de Cobranza (dLocal)' : 'Mercado Pago';
      await step.getByText(method, { exact: true }).click();
      await page.locator('#terms-checkbox').check();
      await page.getByRole('button', { name: 'Finalizar compra' }).click();
      await expect(page.getByRole('button', { name: 'Procesando...' })).toBeDisabled();
      await expect.poll(() => f.counts().newPayments).toBe(1);
      await page.screenshot({ path: testInfo.outputPath(provider + '-before-handoff.png'), fullPage: true });
      f.releasePayment();
      await expect(page.getByRole('heading', { name: 'Pasarela de prueba' })).toBeVisible();
      await page.goBack();
      const panel = page.getByTestId('checkout-payment-return');
      await expect.poll(() => f.counts().statusReads).toBeGreaterThan(0);
      await expect(panel).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Procesando...' })).toHaveCount(0);
      // The browser may restore the form or reload it, depending on BFCache.
      // In either case there must be no unsolicited payment warning.
      await page.screenshot({ path: testInfo.outputPath(provider + '-after-back.png'), fullPage: true });
      await page.goForward();
      await expect(page.getByRole('heading', { name: 'Pasarela de prueba' })).toBeVisible();
      await page.goBack();
      await expect(panel).toHaveCount(0);
      await page.reload();
      await expect(panel).toHaveCount(0);
      expect(f.counts().statusReads).toBeGreaterThan(0);
      expect(f.counts().newOrders).toBe(1);
      expect(f.counts().newPayments).toBe(1);
      expect(await page.evaluate(() => JSON.parse(localStorage.getItem('cart') || '[]').length)).toBe(1);
      await page.screenshot({ path: testInfo.outputPath(provider + '-reload.png'), fullPage: true });
    });

    test(provider + ': restored session never initiates a payment automatically', async ({ page }) => {
      const f = await fixture(page, provider);
      await page.goto('/checkout');
      await page.evaluate(({ key, orderId, provider }) => {
        sessionStorage.setItem(key, JSON.stringify({ orderId, provider }));
      }, { key: markerKey, orderId, provider });
      await page.goto(gateway + '/' + provider);
      await page.goBack();
      await expect.poll(() => f.counts().statusReads).toBeGreaterThan(0);
      await expect(page.getByTestId('checkout-payment-return')).toHaveCount(0);
      expect(f.counts().newOrders).toBe(0);
      expect(f.counts().newPayments).toBe(0);
    });
  }
});

async function chooseCheckout(page:Page, method:string) {
  const step=page.locator('.checkout-step-content');
  const email=step.locator('input[type=email]');
  const shipping=step.getByText('¿Cómo querés recibir tu pedido?',{exact:true});
  const pay=step.getByText(method,{exact:true});
  await expect(email.or(shipping).or(pay).first()).toBeVisible({timeout:15000});
  // After history navigation, the component may remount at step 1 or restore
  // the shipping/payment step. Wait for the active step before interacting.
  if(await email.isVisible()) {
    await email.fill('qa@example.test');
    await step.locator('input[required]').nth(1).fill('QA');
    await step.locator('input[required]').nth(2).fill('Comprador');
    await step.locator('#shipping-phone input').fill('099123456');
    await step.getByRole('button',{name:'Continuar'}).click();
    await expect(shipping).toBeVisible();
  }
  if(await shipping.isVisible()) {
    await step.getByText('Retiro en local',{exact:true}).first().click();
    await step.getByRole('button',{name:'Continuar'}).click();
  }
  await expect(pay).toBeVisible();
  await pay.click();
  await page.locator('#terms-checkbox').check();
  await page.getByRole('button',{name:'Finalizar compra'}).click();
}
test('MP back → MP resume → back → Handy new order only after verified expiry',async({page})=>{
  test.setTimeout(90000);
  const f=await fixture(page,'mercadopago');
  await page.goto('/checkout');
  await chooseCheckout(page,'Mercado Pago');
  f.releasePayment();
  await expect(page).toHaveURL(gateway+'/mercadopago');
  await page.goBack();
  await expect.poll(()=>f.counts().statusReads).toBeGreaterThan(0);
  await chooseCheckout(page,'Mercado Pago');
  await expect(page).toHaveURL(gateway+'/mercadopago');
  expect(f.counts().resumes).toBe(1);
  expect(f.counts().newOrders).toBe(1);
  expect(f.counts().newPayments).toBe(1);
  await page.goBack();
  await chooseCheckout(page,'Handy Pago Directo');
  await expect(page).toHaveURL(gateway+'/handy');
  expect(f.counts().closures).toBe(1);
  expect(f.counts().newOrders).toBe(2);
  expect(f.counts().newPayments).toBe(2);
});
test('MP back → Handy with unverified payment never creates new order',async({page})=>{
  test.setTimeout(90000);
  const f=await fixture(page,'mercadopago');
  await page.goto('/checkout');
  await chooseCheckout(page,'Mercado Pago');
  f.releasePayment();
  await expect(page).toHaveURL(gateway+'/mercadopago');
  await page.goBack();
  f.blockRecovery();
  await chooseCheckout(page,'Handy Pago Directo');
  await expect(page.getByTestId('checkout-payment-return')).toBeVisible();
  expect(f.counts().closures).toBe(1);
  expect(f.counts().newOrders).toBe(1);
  expect(f.counts().newPayments).toBe(1);
});

test('anonymous visitor must sign in before checkout and keeps their cart', async ({ page }) => {
  const f = await fixture(page, 'handy', false);
  await page.goto('/checkout');
  await expect(page.getByTestId('checkout-account-required')).toBeVisible({timeout:15000});
  await expect(page.getByRole('button', {name:'Continuar con Google'})).toBeVisible();
  await expect(page.getByRole('link', {name:'Iniciar sesión o crear cuenta'})).toHaveAttribute('href', '/login?redirect=%2Fcheckout');
  await expect(page.getByRole('button', {name:'Finalizar compra'})).toHaveCount(0);
  expect(f.counts().newOrders).toBe(0);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('cart') || '[]').length)).toBe(1);
  await page.getByRole('link', {name:'Iniciar sesión o crear cuenta'}).click();
  await expect(page).toHaveURL(/\/login\?redirect=%2Fcheckout/);
});

test('prior guest checkout can still be consulted without creating a new order', async ({page}) => {
  const f = await fixture(page, 'handy', false);
  await page.addInitScript(({key, id}) => {
    if(location.origin === 'http://localhost:5173') sessionStorage.setItem(key, JSON.stringify({orderId:id,provider:'handy'}));
  }, {key:markerKey,id:orderId});
  await page.goto('/checkout');
  await expect(page.getByRole('link',{name:'Consultar el estado de una compra anterior'})).toHaveAttribute('href', '/checkout/success?order_id='+orderId+'&provider=handy&checkout_return=1');
  expect(f.counts().newOrders).toBe(0);
});

test('confirmed OAuth return restores checkout and the existing cart', async ({page}) => {
  await fixture(page, 'handy', true);
  // Mock the SDK's already-established session after the real OAuth callback.
  // The provider itself is not contacted from CI.
  await page.addInitScript(() => {
    if (location.origin === 'http://localhost:5173' && location.pathname === '/') sessionStorage.setItem('collectibles_checkout_auth_return_v1', String(Date.now()));
  });
  await page.goto('/');
  await expect(page).toHaveURL(/\/checkout$/, {timeout:15000});
  await expect(page.locator('.checkout-step-content')).toBeVisible();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('cart') || '[]').length)).toBe(1);
  expect(await page.evaluate(() => sessionStorage.getItem('collectibles_checkout_auth_return_v1'))).toBeNull();
});
