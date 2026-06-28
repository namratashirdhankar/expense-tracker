import type { Bootstrap, User } from './types';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:3000/api';

export async function api<T>(path: string, options: RequestInit = {}, user?: User | null): Promise<T> {
  const response = await fetch(`${API_URL}${path}`, {
    ...options,
    headers: {
      'content-type': 'application/json',
      ...(user ? { 'x-user-id': user.id } : {}),
      ...(options.headers || {}),
    },
  });
  if (!response.ok) throw new Error((await response.json()).message || 'Request failed');
  const text = await response.text();
  return text ? JSON.parse(text) : undefined as T;
}

export const login = (name: string, email: string) => api<User>('/auth/login', { method: 'POST', body: JSON.stringify({ name, email }) });
export const bootstrap = (user: User) => api<Bootstrap>('/users/me/bootstrap', {}, user);
export const downloadUrl = (path: string) => `${API_URL}${path}`;
