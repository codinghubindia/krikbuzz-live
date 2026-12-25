import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App } from './App';
import { PushSettingsCard, VoiceAskControls } from './components/BonusFeatures';
import './index.css';

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 3_000,
      retry: 1,
    },
  },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App
        voiceInputSlot={(setQ) => <VoiceAskControls onTranscript={setQ} />}
        pushSettingsSlot={<PushSettingsCard />}
      />
    </QueryClientProvider>
  </StrictMode>,
);
