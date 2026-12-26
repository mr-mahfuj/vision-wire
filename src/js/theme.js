// Loaded in <head> before anything is drawn, so that the page never flashes in the wrong theme.
(() => {
  const root = document.documentElement, dark = matchMedia('(prefers-color-scheme: dark)');
  const saved = () => { try { return localStorage.getItem('theme'); } catch { return null; } };
  const apply = () => {
    const t = saved() ?? (dark.matches ? 'dark' : 'light'); root.dataset.theme = t;
    document.querySelector('meta[name=theme-color]')?.setAttribute('content', t === 'dark' ? '#15163a' : '#f4f6fc');
    document.querySelector('.theme')?.setAttribute('aria-label', t === 'dark' ? 'Use light theme' : 'Use dark theme');
  };
  apply(); dark.addEventListener('change', apply);
  addEventListener('DOMContentLoaded', () => {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'theme';
    b.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><circle class="sun" cx="12" cy="12" r="5"/><path class="rays" d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M4.9 19.1l1.8-1.8M17.3 6.7l1.8-1.8"/><path class="moon" d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z"/></svg>';
    b.onclick = () => {
      const next = root.dataset.theme === 'dark' ? 'light' : 'dark', go = () => { try { localStorage.setItem('theme', next); } catch { /* private mode: lasts until reload */ } apply(); root.dataset.theme = next; };
      if (document.startViewTransition && !matchMedia('(prefers-reduced-motion: reduce)').matches) document.startViewTransition(go); else go();
    };
    document.querySelector('header.site')?.append(b); apply();
  });
})();
