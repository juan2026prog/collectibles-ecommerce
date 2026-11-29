import React, { useState, useEffect } from 'react';
import { BellRing, X, Check } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { evaluateOneSignalOrigin } from '../../config/onesignal';
import {
  COMMERCIAL_TOPICS,
  dismissVisitorCommercialPrompt,
  getRawBrowserPermission,
  getVisitorCommercialPreferences,
  initOneSignalSDK,
  isPushSupported,
  requestVisitorCommercialPush,
  type CommercialTopicKey,
} from '../../lib/pushNotifications';

const PROMPT_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000;

export function VisitorCommercialPushPrompt() {
  const { user } = useAuth();
  const [visible, setVisible] = useState(false);
  const [selectedTopics, setSelectedTopics] = useState<CommercialTopicKey[]>(['launches', 'offers']);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    if (user) {
      setVisible(false);
      return;
    }

    const originCheck = evaluateOneSignalOrigin();
    if (!originCheck.allowed || !isPushSupported()) return;

    const perm = getRawBrowserPermission();
    if (perm !== 'default') return;

    const prefs = getVisitorCommercialPreferences();
    if (prefs.optedIn) return;
    if (prefs.dismissedAt && Date.now() - prefs.dismissedAt < PROMPT_COOLDOWN_MS) return;

    const timer = window.setTimeout(() => {
      if (getRawBrowserPermission() !== 'default') return;
      setVisible(true);
      // Pre-warm OneSignal SDK v16 in the background so clicking Subscribe doesn't hit cold-start timeout
      void initOneSignalSDK().catch(() => undefined);
    }, 6000);

    return () => window.clearTimeout(timer);
  }, [user]);

  if (!visible || user) return null;

  const toggleTopic = (key: CommercialTopicKey) => {
    setSelectedTopics((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
    );
  };

  const handleDismiss = () => {
    dismissVisitorCommercialPrompt();
    setVisible(false);
  };

  const handleSubscribe = async () => {
    if (selectedTopics.length === 0) {
      setFeedback('Elegí al menos un tema de interés.');
      return;
    }
    setSubmitting(true);
    setFeedback(null);
    const res = await requestVisitorCommercialPush(selectedTopics);
    setSubmitting(false);
    if (res.success) {
      setVisible(false);
    } else {
      setFeedback(res.error || 'No se pudo activar la suscripción.');
    }
  };

  return (
    <div
      data-testid="visitor-commercial-push-prompt"
      className="fixed bottom-4 left-4 z-[90] max-w-sm w-[calc(100vw-2rem)] bg-[#0b1020] border border-white/15 rounded-2xl p-4 shadow-2xl text-white"
    >
      <div className="flex items-start justify-between gap-2 mb-2">
        <div className="flex items-center gap-2">
          <BellRing className="w-4 h-4 text-[#f00856] shrink-0" />
          <h4 className="text-xs font-extrabold uppercase tracking-wider">
            Alertas de Lanzamientos y Ofertas
          </h4>
        </div>
        <button
          type="button"
          onClick={handleDismiss}
          aria-label="Cerrar aviso"
          className="text-slate-400 hover:text-white p-1 rounded-lg"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <p className="text-[11px] text-slate-300 leading-relaxed mb-3">
        Recibí avisos opcionales en tu navegador sobre nuevos ingresos, reposiciones, preventas y ofertas. Sin spam.
      </p>

      <div className="flex flex-wrap gap-1.5 mb-3">
        {COMMERCIAL_TOPICS.map((t) => {
          const active = selectedTopics.includes(t.key);
          return (
            <button
              key={t.key}
              type="button"
              onClick={() => toggleTopic(t.key)}
              className={`px-2 py-1 rounded-lg text-[10px] font-bold border transition-colors flex items-center gap-1 cursor-pointer ${
                active
                  ? 'bg-[#f00856]/20 border-[#f00856] text-white'
                  : 'bg-white/5 border-white/10 text-slate-400 hover:text-white'
              }`}
            >
              {active && <Check className="w-3 h-3 text-[#f00856]" />}
              {t.label}
            </button>
          );
        })}
      </div>

      {feedback && (
        <p className="text-[11px] text-amber-400 mb-2">{feedback}</p>
      )}

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={handleSubscribe}
          disabled={submitting}
          className="flex-1 px-3 py-2 rounded-xl bg-[#f00856] hover:bg-[#d0074a] text-white text-xs font-bold transition-colors disabled:opacity-50 cursor-pointer"
        >
          {submitting ? 'Activando...' : 'Quiero recibir alertas'}
        </button>
        <button
          type="button"
          onClick={handleDismiss}
          className="px-3 py-2 rounded-xl bg-white/5 hover:bg-white/10 text-slate-300 text-xs font-bold transition-colors cursor-pointer"
        >
          Ahora no
        </button>
      </div>
    </div>
  );
}

export default VisitorCommercialPushPrompt;
