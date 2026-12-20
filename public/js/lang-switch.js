(function () {
  'use strict';

  var SUPPORTED = ['en', 'fr-ca'];
  var STORAGE_KEY = 'atlanticCommonsUiLang';

  function getStoredLang() {
    try {
      var stored = window.localStorage.getItem(STORAGE_KEY);
      return SUPPORTED.indexOf(stored) !== -1 ? stored : null;
    } catch (err) {
      // localStorage unavailable (private browsing, disabled, etc.) —
      // fall through to browser-language detection for this page view.
      return null;
    }
  }

  function storeLang(lang) {
    try {
      window.localStorage.setItem(STORAGE_KEY, lang);
    } catch (err) {
      // Nothing to do — the switch still applies to the current page.
    }
  }

  /** fr-ca is the only French variant this project supports (DESIGN.md §1/§4). */
  function detectBrowserLang() {
    var candidates = navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language || 'en'];
    for (var i = 0; i < candidates.length; i++) {
      var tag = String(candidates[i]).toLowerCase();
      if (tag.indexOf('fr') === 0) return 'fr-ca';
      if (tag.indexOf('en') === 0) return 'en';
    }
    return 'en';
  }

  /**
   * A var's value is normally a plain string (e.g. the `{id}` in
   * "Unknown schema {id}"), but can also be a bilingual `{en, 'fr-ca'?}`
   * object — a schema's own `label` (DESIGN.md §13) substituted into a
   * chrome string like "Create {schema}" — resolved against the language
   * being applied, falling back to `en`.
   */
  function interpolate(template, vars, lang) {
    var text = template;
    for (var key in vars) {
      if (Object.prototype.hasOwnProperty.call(vars, key)) {
        var value = vars[key];
        if (value && typeof value === 'object') {
          value = value[lang] || value.en;
        }
        text = text.split('{' + key + '}').join(value);
      }
    }
    return text;
  }

  function applyLang(lang) {
    var dict = window.__I18N__ || {};

    document.documentElement.setAttribute('lang', lang);

    var nodes = document.querySelectorAll('[data-i18n]');
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      var entry = dict[el.getAttribute('data-i18n')];
      if (!entry) continue;
      var varsAttr = el.getAttribute('data-i18n-vars');
      var vars = varsAttr ? JSON.parse(varsAttr) : {};
      el.textContent = interpolate(entry[lang] || entry.en, vars, lang);
    }

    var fieldLabels = document.querySelectorAll('[data-label-en]');
    for (var j = 0; j < fieldLabels.length; j++) {
      var labelEl = fieldLabels[j];
      var fr = labelEl.getAttribute('data-label-fr-ca');
      var en = labelEl.getAttribute('data-label-en');
      labelEl.textContent = lang === 'fr-ca' && fr ? fr : en;
    }

    var buttons = document.querySelectorAll('.lang-switch [data-lang]');
    for (var k = 0; k < buttons.length; k++) {
      buttons[k].classList.toggle('active', buttons[k].getAttribute('data-lang') === lang);
    }
  }

  function init() {
    var lang = getStoredLang() || detectBrowserLang();
    applyLang(lang);
    // Only persist once a language is actually known to be in effect —
    // keeps a fresh visitor's very first (header-matched) render and this
    // client-side pass consistent without writing on every single load.
    storeLang(lang);

    var buttons = document.querySelectorAll('.lang-switch [data-lang]');
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].addEventListener('click', function (event) {
        var chosen = event.currentTarget.getAttribute('data-lang');
        storeLang(chosen);
        applyLang(chosen);
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
