import { useEffect, useSyncExternalStore } from 'react';
import type { GenerationStatus } from '../shared/generation';
import { invokeUI } from '../lib/commands';
let state: GenerationStatus = {
  jobs: [],
  paused: false,
  settings: {
    connection: 'official',
    officialToken: false,
    relay: { baseUrl: '', hasKey: false, models: null, slot: 'custom', slots: [], lastQuota: null },
    dailyImageLimit: 200,
    hasToken: false,
    continuous: false,
    agentMode: 'confirm',
    agentQueueControl: false,
    limitEnabled: false,
    dailyLimit: 100,
  },
  subscription: null,
  balance: 0,
  accountError: '',
};
const listeners = new Set<() => void>();
let connected = false;
function publish(value: GenerationStatus) {
  state = value;
  for (const fn of listeners) fn();
}
export function useGeneration() {
  useEffect(() => {
    if (connected || !window.studio) return;
    connected = true;
    window.studio.onCommandEvent((event) => {
      if (event.type === 'generation') publish(event.data);
    });
    const refreshOnReturn = () => {
      if (
        document.visibilityState === 'visible' &&
        navigator.onLine &&
        state.settings.connection === 'official' &&
        state.settings.hasToken
      )
        void invokeUI('account.refresh', { ifStale: true }).catch(() => {});
    };
    window.addEventListener('focus', refreshOnReturn);
    window.addEventListener('online', refreshOnReturn);
    document.addEventListener('visibilitychange', refreshOnReturn);
    const initial = state;
    void invokeUI('account.get', {})
      .then((value) => {
        if (state === initial) publish(value);
        // A reopened window may already have focus before the account snapshot arrives.
        refreshOnReturn();
      })
      .catch(() => {});
  }, []);
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    () => state,
  );
}
