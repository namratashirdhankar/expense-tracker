import { useEffect } from 'react';
import { refreshAppSafely } from './appRefresh';

/**
 * After approval, refresh the in-app data without reloading the whole browser
 * page. A hard reload could make the UI appear empty if one API request failed
 * during startup, even though the transactions were still safely stored in D1.
 */
export default function ApproveRefreshFix() {
  useEffect(() => {
    const originalFetch = window.fetch.bind(window);

    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await originalFetch(input, init);
      const url = typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
      const method = String(init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();

      if (method === 'PATCH' && /\/review\/[^/]+\/approve(?:\?|$)/.test(url) && response.ok) {
        window.setTimeout(() => { void refreshAppSafely(); }, 100);
      }

      return response;
    };

    return () => {
      window.fetch = originalFetch;
    };
  }, []);

  return null;
}
