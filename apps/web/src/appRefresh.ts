const CORE_PATHS = ['/bootstrap', '/dashboard', '/review', '/transactions'];

/**
 * Refresh the React app without reloading the whole browser page.
 * We first verify that the core API endpoints are healthy so a temporary
 * backend failure can never replace the current on-screen transaction data
 * with an empty initial state.
 */
export async function refreshAppSafely(): Promise<boolean> {
  const results = await Promise.all(
    CORE_PATHS.map(async path => {
      try {
        const response = await fetch(`${path}${path.includes('?') ? '&' : '?'}refresh=${Date.now()}`, {
          cache: 'no-store',
          headers: { 'cache-control': 'no-cache' },
        });
        return response.ok;
      } catch {
        return false;
      }
    }),
  );

  if (!results.every(Boolean)) return false;
  window.dispatchEvent(new Event('expensepilot:refresh-app'));
  return true;
}
