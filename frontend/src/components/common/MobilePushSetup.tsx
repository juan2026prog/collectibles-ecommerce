import React, { useState } from 'react';
import {
  BellRing,
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  Share2,
  ChevronDown,
  ChevronUp,
  Smartphone,
  Monitor,
  Trash2,
  ShieldAlert,
} from 'lucide-react';
import {
  getMobilePlatform,
  getDevicePushTitle,
  isStandaloneMode,
  type PushStatusInfo,
  type MobilePlatform,
  type DeviceSubscriptionRecord,
} from '../../lib/pushNotifications';

export interface MobilePushSetupProps {
  userId: string;
  vendorId?: string | null;
  pushStatus: PushStatusInfo;
  devices?: DeviceSubscriptionRecord[];
  onActivate: () => Promise<void>;
  onDeactivate: () => Promise<void>;
  onDeactivateDevice?: (deviceId: string) => Promise<void>;
  onTest: (e: React.MouseEvent) => Promise<void>;
  registeringPush?: boolean;
  sendingTest?: boolean;
  theme?: 'light' | 'dark';
}

export function MobilePushSetup({
  pushStatus,
  devices = [],
  onActivate,
  onDeactivate,
  onDeactivateDevice,
  onTest,
  registeringPush = false,
  sendingTest = false,
  theme = 'light',
}: MobilePushSetupProps) {
  const platform: MobilePlatform = getMobilePlatform();
  const [showIOSInstructions, setShowIOSInstructions] = useState(false);

  const isIOS = platform === 'ios';
  const isDesktop = platform === 'desktop';
  const standalone = isIOS ? isStandaloneMode() : false;
  const isGranted =
    pushStatus.state === 'granted' &&
    Boolean(pushStatus.optedIn) &&
    Boolean(pushStatus.subscriptionId);
  const isDenied = pushStatus.state === 'denied';
  const isUnconfigured = pushStatus.state === 'unconfigured';
  const isNotSupported = pushStatus.state === 'not_supported';
  const isError = pushStatus.state === 'error';
  const isDark = theme === 'dark';

  const titleText = getDevicePushTitle(platform);

  const DeviceIcon = isDesktop ? Monitor : Smartphone;

  return (
    <div
      data-testid="mobile-push-setup-card"
      data-platform={platform}
      className={`p-5 rounded-xl border mb-6 shadow-sm ${
        isDark
          ? 'bg-indigo-950/20 border-indigo-500/20 text-white'
          : 'bg-gradient-to-r from-indigo-50/50 to-purple-50/50 border-indigo-100 text-gray-900'
      }`}
    >
      <div className="flex items-center justify-between gap-2 mb-3">
        <div className="flex items-center gap-2">
          <DeviceIcon className={`w-5 h-5 ${isDark ? 'text-indigo-400' : 'text-indigo-600'}`} />
          <h4 className={`text-sm font-bold uppercase tracking-wide ${isDark ? 'text-white' : 'text-gray-900'}`}>
            {titleText}
          </h4>
        </div>
        {isGranted && (
          <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-600 border border-emerald-500/30">
            Activo
          </span>
        )}
      </div>

      {/* CASE 0: Origin blocked or unconfigured */}
      {isUnconfigured && (
        <div
          data-testid="push-unconfigured-notice"
          className="bg-amber-50 border border-amber-200 p-3.5 rounded-lg text-xs text-amber-800 space-y-1.5"
        >
          <div className="flex items-center gap-1.5 font-bold text-amber-900">
            <ShieldAlert className="w-4 h-4 text-amber-600 shrink-0" />
            <span>
              {pushStatus.originReason === 'redirect_to_canonical'
                ? 'Activación disponible desde el dominio oficial https://collectibles.com.uy.'
                : 'Las notificaciones push de producción solo están habilitadas en https://collectibles.com.uy.'}
            </span>
          </div>
          {pushStatus.canonicalRedirectUrl && (
            <a
              href={pushStatus.canonicalRedirectUrl}
              className="inline-block font-bold text-indigo-600 underline"
            >
              Ir a collectibles.com.uy
            </a>
          )}
        </div>
      )}

      {/* CASE 1: iOS Non-Standalone (Safari browser mode) */}
      {!isUnconfigured && isIOS && !standalone && (
        <div className="space-y-4">
          <p className={`text-xs font-medium leading-relaxed ${isDark ? 'text-slate-300' : 'text-gray-700'}`}>
            Para recibir avisos aunque Collectibles esté cerrado, primero agregá
            Collectibles a tu pantalla de inicio.
          </p>

          <button
            type="button"
            onClick={() => setShowIOSInstructions(!showIOSInstructions)}
            className="text-xs font-bold text-indigo-600 hover:text-indigo-800 flex items-center gap-1 transition-colors"
          >
            {showIOSInstructions ? (
              <>
                <span>Ocultar instrucciones</span>
                <ChevronUp className="w-4 h-4" />
              </>
            ) : (
              <>
                <span>Cómo instalar</span>
                <ChevronDown className="w-4 h-4" />
              </>
            )}
          </button>

          {showIOSInstructions && (
            <div
              data-testid="ios-pwa-instructions"
              className="bg-white/80 p-4 rounded-lg border border-indigo-100 text-xs text-gray-700 space-y-2 mt-2"
            >
              <p className="font-bold text-gray-900 mb-2">Instrucciones de instalación:</p>
              <ol className="list-decimal list-inside space-y-1.5 font-medium text-gray-600">
                <li>Abrí Collectibles en Safari.</li>
                <li className="flex items-center gap-1 inline-flex flex-wrap">
                  Tocá Compartir <Share2 className="w-3.5 h-3.5 inline text-indigo-600 mx-0.5" />.
                </li>
                <li>Elegí &quot;Agregar a pantalla de inicio&quot;.</li>
                <li>Abrí Collectibles desde el nuevo icono.</li>
                <li>Volvé a Configuración &gt; Notificaciones.</li>
              </ol>
            </div>
          )}
        </div>
      )}

      {/* CASE 2: Non-iOS or iOS Standalone */}
      {!isUnconfigured && (!isIOS || standalone) && (
        <div className="space-y-4">
          {isIOS && standalone && (
            <p className={`text-xs font-medium ${isDark ? 'text-slate-300' : 'text-gray-700'}`}>
              Collectibles está instalado en este celular.
            </p>
          )}

          {!isIOS && !isGranted && !isDenied && !isNotSupported && (
            <p className={`text-xs font-medium ${isDark ? 'text-slate-300' : 'text-gray-700'}`}>
              {isDesktop
                ? 'Recibí alertas instantáneas en tu navegador de escritorio (Chrome, Edge o Safari) sobre compras, ventas y envíos.'
                : 'Recibí avisos de nuevas ventas y eventos importantes aunque Collectibles esté cerrado.'}
            </p>
          )}

          {isNotSupported && (
            <div className="bg-slate-100 border border-slate-200 p-3.5 rounded-lg text-xs text-slate-700">
              Este navegador no admite notificaciones Push Web.
            </div>
          )}

          {isError && (
            <div
              data-testid="push-error-banner"
              className="bg-rose-50 border border-rose-200 p-3.5 rounded-lg text-xs text-rose-800 space-y-1"
            >
              <div className="flex items-center gap-1.5 font-bold text-rose-900">
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                <span>
                  {pushStatus.syncPending
                    ? 'Sincronización pendiente con tu cuenta. Reintentá para confirmar este dispositivo.'
                    : pushStatus.initError || 'No se pudo completar el registro de notificaciones.'}
                </span>
              </div>
            </div>
          )}

          {isDenied && (
            <div className="bg-amber-50 border border-amber-200 p-3.5 rounded-lg text-xs text-amber-800 space-y-1">
              <div className="flex items-center gap-1.5 font-bold text-amber-900">
                <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
                <span>Las notificaciones están bloqueadas para Collectibles en este navegador.</span>
              </div>
              <p className="pl-5 text-amber-700">
                Permitilas desde Configuración del sitio &gt; Notificaciones.
              </p>
            </div>
          )}

          {isGranted && (
            <div className="space-y-3">
              <div className="flex items-center gap-2 text-xs font-bold text-emerald-800 bg-emerald-50 border border-emerald-200 px-3 py-2 rounded-lg">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>
                  {isDesktop
                    ? 'Esta computadora recibe notificaciones en este navegador.'
                    : 'Este celular recibe notificaciones en segundo plano.'}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={onTest}
                  disabled={sendingTest}
                  className="text-xs bg-emerald-600 text-white font-bold px-3.5 py-2 rounded-lg hover:bg-emerald-700 transition-all shadow-sm active:scale-95 disabled:opacity-50 flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${sendingTest ? 'animate-spin' : ''}`} />
                  {sendingTest ? 'Enviando...' : 'Enviar prueba'}
                </button>

                <button
                  type="button"
                  onClick={onDeactivate}
                  className="text-xs bg-white text-red-600 border border-red-200 font-bold px-3.5 py-2 rounded-lg hover:bg-red-50 transition-all active:scale-95 shadow-sm cursor-pointer"
                >
                  Desactivar
                </button>
              </div>
            </div>
          )}

          {!isGranted && !isDenied && !isNotSupported && (
            <div className="pt-1">
              <button
                type="button"
                onClick={onActivate}
                disabled={registeringPush}
                className="text-xs bg-indigo-600 text-white font-bold px-4 py-2.5 rounded-lg hover:bg-indigo-700 transition-all shadow-sm active:scale-95 disabled:opacity-50 flex items-center gap-2 cursor-pointer"
              >
                <BellRing className="w-4 h-4" />
                {registeringPush ? 'Activando...' : 'Activar notificaciones'}
              </button>
            </div>
          )}
        </div>
      )}

      {/* Registered devices for current user */}
      {devices.length > 0 && (
        <div className={`mt-4 pt-3 border-t ${isDark ? 'border-white/10' : 'border-indigo-100'}`}>
          <p className={`text-[11px] font-bold uppercase tracking-wider mb-2 ${isDark ? 'text-slate-400' : 'text-gray-500'}`}>
            Mis dispositivos registrados ({devices.length})
          </p>
          <div className="space-y-1.5">
            {devices.map((dev) => {
              const isCurrent = Boolean(pushStatus.subscriptionId && dev.provider_subscription_id === pushStatus.subscriptionId);
              return (
                <div
                  key={dev.id || dev.provider_subscription_id}
                  className={`flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-xs border ${
                    isDark ? 'bg-white/5 border-white/10' : 'bg-white/80 border-indigo-100'
                  }`}
                >
                  <div className="min-w-0">
                    <span className="font-bold">{dev.device_name || 'Navegador Web'}</span>
                    {isCurrent && (
                      <span className="ml-2 text-[10px] font-bold px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-500">
                        Este dispositivo
                      </span>
                    )}
                  </div>
                  {onDeactivateDevice && dev.id && (
                    <button
                      type="button"
                      onClick={() => onDeactivateDevice(dev.id!)}
                      className="text-rose-500 hover:text-rose-700 p-1 rounded cursor-pointer"
                      title="Quitar dispositivo"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

export default MobilePushSetup;
