// The Storage getter can throw in restricted browser contexts. Writes can also
// fail independently (for example, if the tab has reached its quota).
function optionalStorage(area: 'localStorage' | 'sessionStorage') {
  return {
    getItem(key: string) {
      try { return window[area].getItem(key); }
      catch { return null; }
    },
    setItem(key: string, value: string | null) {
      try {
        if (value === null) window[area].removeItem(key);
        else window[area].setItem(key, value);
      } catch { /* Theme, layout and draft persistence are best effort. */ }
    },
  };
}

export const savedPreferences = optionalStorage('localStorage');
export const drafts = optionalStorage('sessionStorage');
