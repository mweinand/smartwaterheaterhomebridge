import { useEffect, useRef, useState } from 'react';

const CONNECTED_REFRESH_INTERVAL = 120_000;
const DISCONNECTED_REFRESH_INTERVAL = 20_000;
const MAX_RECONNECT_DELAY = 30_000;

type LiveDataOptions<T> = {
  notFoundMessage?: string;
  applyUpdate: (current: T | null, value: unknown) => T | null;
};

export function useLiveData<T>(
  url: string,
  parse: (value: unknown) => T,
  { notFoundMessage, applyUpdate }: LiveDataOptions<T>,
) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const dataRef = useRef<T | null>(null);

  useEffect(() => {
    let disposed = false;
    let controller: AbortController | undefined;
    let refreshTimer: ReturnType<typeof setTimeout> | undefined;
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
    let requestTimeout: ReturnType<typeof setTimeout> | undefined;
    let socket: WebSocket | undefined;
    let reconnectDelay = 1_000;
    let refreshing = false;
    let refreshAfterCurrent = false;
    let updateRevision = 0;

    async function refresh() {
      if (refreshing || disposed) return;
      refreshing = true;
      const requestRevision = updateRevision;
      controller = new AbortController();
      let timedOut = false;
      requestTimeout = setTimeout(() => {
        timedOut = true;
        controller?.abort();
      }, 15_000);
      try {
        const response = await fetch(url, { signal: controller.signal, cache: 'no-store' });
        if (response.status === 404 && notFoundMessage) throw new Error(notFoundMessage);
        if (!response.ok) throw new Error(`Request failed (HTTP ${response.status})`);
        const result = parse(await response.json());
        if (!disposed && !controller.signal.aborted && requestRevision === updateRevision) {
          dataRef.current = result;
          setData(result);
          setError(null);
        }
      } catch (reason) {
        if (!disposed) {
          setError(timedOut ? 'Request timed out' : reason instanceof Error ? reason.message : 'Unable to load water heaters');
        }
      } finally {
        clearTimeout(requestTimeout);
        refreshing = false;
        if (refreshAfterCurrent && !disposed) {
          refreshAfterCurrent = false;
          void refresh();
        } else {
          scheduleRefresh();
        }
      }
    }

    function scheduleRefresh() {
      clearTimeout(refreshTimer);
      if (disposed) return;
      const delay = socket?.readyState === 1
        ? CONNECTED_REFRESH_INTERVAL
        : DISCONNECTED_REFRESH_INTERVAL;
      refreshTimer = setTimeout(() => { void refresh(); }, delay);
    }

    function connect() {
      if (disposed || typeof WebSocket === 'undefined') return;
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const nextSocket = new WebSocket(`${protocol}//${window.location.host}/updates`);
      socket = nextSocket;
      nextSocket.addEventListener('open', () => {
        reconnectDelay = 1_000;
        void refresh();
      });
      nextSocket.addEventListener('message', event => {
        if (disposed || typeof event.data !== 'string') return;
        try {
          const value: unknown = JSON.parse(event.data);
          const needsInitialReconciliation = dataRef.current === null;
          const updated = applyUpdate(dataRef.current, value);
          updateRevision += 1;
          dataRef.current = updated;
          setData(updated);
          setError(null);
          if (needsInitialReconciliation) {
            if (refreshing) refreshAfterCurrent = true;
            else void refresh();
          }
        } catch {
          return;
        }
      });
      nextSocket.addEventListener('close', () => {
        if (socket === nextSocket) socket = undefined;
        if (disposed) return;
        scheduleRefresh();
        reconnectTimer = setTimeout(connect, reconnectDelay);
        reconnectDelay = Math.min(reconnectDelay * 2, MAX_RECONNECT_DELAY);
      });
      nextSocket.addEventListener('error', () => nextSocket.close());
    }

    void refresh();
    connect();
    return () => {
      disposed = true;
      controller?.abort();
      socket?.close();
      clearTimeout(refreshTimer);
      clearTimeout(reconnectTimer);
      clearTimeout(requestTimeout);
    };
  }, [url, parse, notFoundMessage, applyUpdate]);

  return { data, error };
}
