'use client';

import { useEffect, useEffectEvent } from 'react';
import { createClient } from '@/lib/supabase/client';

const REFRESH_DEBOUNCE_MS = 300;
const RECONNECT_REFRESH_DELAY_MS = 1000;

export function useApplicationRealtime(
  refresh: () => void,
  enabled: boolean,
  candidateId?: string
) {
  const refreshApplications = useEffectEvent(refresh);

  useEffect(() => {
    if (!enabled) return;
    const supabase = createClient();
    const filter = candidateId ? { filter: `candidate_id=eq.${candidateId}` } : {};
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let subscribedOnce = false;

    // Single trailing-debounce entry point so bursts (focus + visibilitychange,
    // postgres_changes storms, extension postMessage) produce at most one refresh.
    const scheduleRefresh = (delayMs = REFRESH_DEBOUNCE_MS) => {
      if (!active) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        if (active) refreshApplications();
      }, delayMs);
    };

    const refreshAfterExtensionSave = (event: MessageEvent) => {
      if (
        event.origin === window.location.origin &&
        (event.data?.type === 'NEXTKIN_OUTSIDE_APPLICATION_SAVED' ||
          event.data?.type === 'NEXTKIN_APPLICATION_SUBMITTED')
      ) {
        scheduleRefresh();
      }
    };
    window.addEventListener('message', refreshAfterExtensionSave);

    // Re-sync on focus and visibilitychange to recover from background tab socket sleep
    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') scheduleRefresh();
    };
    window.addEventListener('focus', refreshWhenVisible);
    document.addEventListener('visibilitychange', refreshWhenVisible);

    // Supabase passes the change payload to the handler, so keep it zero-arg.
    const refreshOnChange = () => scheduleRefresh();

    const channel = supabase
      .channel(`application-updates-${crypto.randomUUID()}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'job_submissions', ...filter },
        refreshOnChange
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'outside_jobs', ...filter },
        refreshOnChange
      )
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          // The initial subscription follows the page's own first load, so only
          // subsequent SUBSCRIBED events (reconnects) need to refetch.
          if (subscribedOnce) scheduleRefresh();
          subscribedOnce = true;
          return;
        }
        if (status === 'TIMED_OUT' || status === 'CHANNEL_ERROR') {
          scheduleRefresh(RECONNECT_REFRESH_DELAY_MS);
        }
      });

    return () => {
      active = false;
      clearTimeout(timer);
      window.removeEventListener('message', refreshAfterExtensionSave);
      window.removeEventListener('focus', refreshWhenVisible);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
      void supabase.removeChannel(channel);
    };
  }, [candidateId, enabled]);
}
