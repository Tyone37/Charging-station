(() => {
  const root = document.documentElement;
  const preference = window.matchMedia('(prefers-color-scheme: dark)');
  let saved;
  try { saved = localStorage.getItem('charging-theme'); } catch {}
  let chosen = saved === 'dark' || saved === 'light' ? saved : null;
  function apply(theme) {
    root.dataset.theme = theme;
    root.style.colorScheme = theme;
    const dark = theme === 'dark';
    const button = document.getElementById('theme-toggle');
    if (button) {
      button.innerHTML = '<img src="./assets/sun.png" width="28" height="28" alt="" />';
      button.classList.toggle('theme-night-action', !dark);
      button.setAttribute('aria-label', dark ? 'Chuyển sang giao diện sáng' : 'Chuyển sang giao diện tối');
      button.setAttribute('aria-pressed', String(dark));
      button.title = button.getAttribute('aria-label');
    }
  }
  apply(chosen || (preference.matches ? 'dark' : 'light'));
  preference.addEventListener('change', event => {
    if (!chosen) apply(event.matches ? 'dark' : 'light');
  });
  document.addEventListener('DOMContentLoaded', () => {
    apply(root.dataset.theme);
    document.getElementById('theme-toggle').addEventListener('click', () => {
      chosen = root.dataset.theme === 'dark' ? 'light' : 'dark';
      try { localStorage.setItem('charging-theme', chosen); } catch {}
      apply(chosen);
    });
  });
})();
