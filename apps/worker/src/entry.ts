import worker from './index';

interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  TOKEN_ENCRYPTION_KEY: string;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const response = await worker.fetch(request, env);
    const url = new URL(request.url);

    // The OAuth callback historically combined the session cookie and the
    // one-time OAuth state cleanup cookie into a single Set-Cookie header.
    // Browsers must receive Set-Cookie values separately. Keep the session
    // cookie here; the stale state cookie is harmless and is overwritten on
    // the next login attempt.
    if (url.pathname === '/auth/google/callback') {
      const cookie = response.headers.get('set-cookie');
      const marker = ', ep_oauth_state=';
      if (cookie && cookie.includes(marker)) {
        const sessionCookie = cookie.slice(0, cookie.indexOf(marker));
        const headers = new Headers(response.headers);
        headers.delete('set-cookie');
        headers.append('set-cookie', sessionCookie);
        return new Response(response.body, {
          status: response.status,
          statusText: response.statusText,
          headers,
        });
      }
    }

    return response;
  },
};
