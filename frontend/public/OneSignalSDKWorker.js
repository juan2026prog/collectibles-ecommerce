// OneSignal Web SDK v16 Service Worker
// Registered synchronously at root scope (`/OneSignalSDKWorker.js`)
try {
  importScripts('https://cdn.onesignal.com/sdks/web/v16/OneSignalSDK.sw.js');
} catch (err) {
  console.error('[OneSignal Worker ImportScripts Error]:', err);
}
