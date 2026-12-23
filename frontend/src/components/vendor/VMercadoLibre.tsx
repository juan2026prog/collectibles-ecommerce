import { useState, useEffect } from 'react';
import { supabase } from '../../lib/supabase';
import { useToast } from '../../components/admin/Toast';
import MLSyncWorkspace from '../shared/MLSyncWorkspace';

export default function VMercadoLibre() {
  const { toast } = useToast();
  const [dbClientId, setDbClientId] = useState('');

  useEffect(() => {
    supabase
      .rpc('get_public_ml_client_id')
      .then(({ data }) => {
        if (data) setDbClientId(String(data));
      });
  }, []);

  function handleConnect() {
    const clientId = import.meta.env.VITE_ML_CLIENT_ID || dbClientId;
    if (!clientId) {
      toast.error('Configuración de Mercado Libre ausente (Falta Client ID).');
      return;
    }
    const safeOrigin =
      window.location.hostname.endsWith('collectibles.uy') &&
      !window.location.hostname.endsWith('collectibles.com.uy')
        ? 'https://collectibles.com.uy'
        : window.location.origin;
    const redirectUri = `${safeOrigin}/vendor/ml/callback`;
    const stateToken = `vml_${Math.random().toString(36).substring(2, 15)}_${Date.now()}`;
    localStorage.setItem('vml_oauth_state', stateToken);

    const authUrl = `https://auth.mercadolibre.com.uy/authorization?response_type=code&client_id=${clientId}&redirect_uri=${encodeURIComponent(redirectUri)}&state=${stateToken}`;
    toast.info('Redireccionando a Mercado Libre...');
    window.location.href = authUrl;
  }

  return <MLSyncWorkspace mode="vendor" onConnectOAuth={handleConnect} />;
}
