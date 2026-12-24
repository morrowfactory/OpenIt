// Shared by the static planner and both release pages. Keep in sync with i18n/ui.ts.
(() => {
  const languages = ['zh', 'en', 'es', 'fr', 'ru', 'ja', 'de', 'ar'];
  const key = 'openit.language';
  let preferred = navigator.languages?.[0] || navigator.language;
  try { preferred = localStorage.getItem(key) || preferred; } catch { /* private browsing */ }
  const language = languages.find(code => code === preferred.toLowerCase().split('-')[0]) || 'en';
  const root = document.documentElement;
  function select(code) {
    root.lang = code === 'zh' ? 'zh-CN' : code;
    root.dir = code === 'ar' ? 'rtl' : 'ltr';
    window.openItLocale = { language: code, index: languages.indexOf(code) - 1 };
  }
  select(language);
  document.addEventListener('DOMContentLoaded', () => {
    const selector = document.getElementById('cargoLanguage');
    if (!selector) return;
    function options() {
      const names = new Intl.DisplayNames([root.lang], { type: 'language' });
      selector.replaceChildren(...languages.map(code =>
        new Option(names.of(code), code, false, code === window.openItLocale.language)));
    }
    options();
    selector.onchange = () => {
      select(selector.value);
      try { localStorage.setItem(key, selector.value); } catch { /* keep in memory */ }
      options();
      window.localizeCargo(document.body);
      window.localizeCargo(document.querySelector('title'));
    };
  });
})();