import { useSyncExternalStore } from 'react';
import { prefersNativePdf } from '../utils/mobileDevice';

function subscribe(listener: () => void) {
  window.addEventListener('resize', listener);
  return () => window.removeEventListener('resize', listener);
}

function snapshot() {
  return typeof window !== 'undefined' && prefersNativePdf(window.navigator, window.innerWidth);
}

export function useNativePdf() {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
