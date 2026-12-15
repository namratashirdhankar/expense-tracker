// Node 25+ ships its own global localStorage, which shadows jsdom's and does not persist without
// --localstorage-file. Give tests a working in-memory Storage so they behave the same on every Node version.
function storageWorks() {
  try {
    window.localStorage.setItem('__probe__', '1');
    const ok = window.localStorage.getItem('__probe__') === '1';
    window.localStorage.removeItem('__probe__');
    return ok;
  } catch {
    return false;
  }
}

if (typeof window !== 'undefined' && !storageWorks()) {
  const data = new Map<string, string>();
  const memory: Storage = {
    get length() { return data.size; },
    clear: () => data.clear(),
    getItem: key => (data.has(key) ? data.get(key)! : null),
    key: index => Array.from(data.keys())[index] ?? null,
    removeItem: key => { data.delete(key); },
    setItem: (key, value) => { data.set(key, String(value)); },
  };
  Object.defineProperty(window, 'localStorage', { configurable: true, value: memory });
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: memory });
}
