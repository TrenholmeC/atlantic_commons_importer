import { describe, expect, it } from 'vitest';
import { isUiLang, translator, UI_LANGUAGES } from './translations';

describe('isUiLang', () => {
  it('accepts exactly the supported UI languages', () => {
    expect(isUiLang('en')).toBe(true);
    expect(isUiLang('fr-ca')).toBe(true);
  });

  it('rejects plain French, unsupported codes, and non-strings', () => {
    expect(isUiLang('fr')).toBe(false);
    expect(isUiLang('es')).toBe(false);
    expect(isUiLang(undefined)).toBe(false);
    expect(isUiLang(42)).toBe(false);
  });
});

describe('translator', () => {
  it('returns the English string for a key with no variables', () => {
    const t = translator('en');
    expect(t('errorHeading')).toBe('Error');
  });

  it('returns the Canadian French string for the same key', () => {
    const t = translator('fr-ca');
    expect(t('errorHeading')).toBe('Erreur');
  });

  it('interpolates {var} placeholders', () => {
    expect(translator('en')('unknownSchema', { id: 'ghost' })).toBe('Unknown schema "ghost".');
    expect(translator('fr-ca')('unknownSchema', { id: 'ghost' })).toBe('Schéma inconnu « ghost ».');
  });

  it('has both languages covered for every exported UI language', () => {
    // Regression guard: `strings` is typed to require every UI_LANGUAGES
    // entry per key, but this also exercises it at runtime.
    for (const lang of UI_LANGUAGES) {
      expect(translator(lang)('createItemButton')).toBeTruthy();
    }
  });
});
