import { useEffect } from 'react';

/**
 * Review approval persists correctly on the API, but the legacy App refreshes
 * bootstrap/dashboard/review/transactions together. If any one of those
 * follow-up requests fails, the approved card can remain visible even though
 * the PATCH succeeded. Until the review screen is refactored to update its own
 * state, reload after a successful approval so the Review Inbox reflects D1.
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
        window.setTimeout(() => window.location.reload(), 150);
      }

      return response;
    };

    return () => {
      window.fetch = originalFetch;
    };
  }, []);

  return null;
}
