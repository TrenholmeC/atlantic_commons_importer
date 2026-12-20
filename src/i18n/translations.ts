import type { LocalizedText } from '../schema/schemaTypes';

export const UI_LANGUAGES = ['en', 'fr-ca'] as const;
export type UiLang = (typeof UI_LANGUAGES)[number];

export function isUiLang(value: unknown): value is UiLang {
  return typeof value === 'string' && (UI_LANGUAGES as readonly string[]).includes(value);
}

/** Picks the current UI language's text out of a bilingual `LocalizedText` (e.g. a schema's own `label`/`description`), falling back to `en` when there's no `fr-ca` translation yet. */
export function pickLocalized(text: LocalizedText, lang: UiLang): string {
  return text[lang] ?? text.en;
}

/**
 * Static UI chrome text for the web form, in English and Canadian French
 * (not plain French — see DESIGN.md §1/§4). This is separate from the
 * per-property `labels` in properties.json: those are *data* about a
 * Wikibase property, enriched onto each PropertySpec; these are fixed
 * interface strings the form itself renders around that data.
 */
const strings = {
  siteTitle: { en: 'Atlantic Commons Item Importer', 'fr-ca': "Importateur d'éléments Atlantic Commons" },
  chooseSchemaIntro: {
    en: 'Choose an item schema to create a new item on atlanticcommons.ca:',
    'fr-ca': "Choisissez un schéma d'élément pour créer un nouvel élément sur atlanticcommons.ca :",
  },
  backToAllSchemas: { en: '← All schemas', 'fr-ca': '← Tous les schémas' },
  createItemTitle: {
    en: 'Create {schema} — Atlantic Commons Item Importer',
    'fr-ca': "Créer {schema} — Importateur d'éléments Atlantic Commons",
  },
  createItemHeading: {
    en: 'Create a new "{schema}" item',
    'fr-ca': 'Créer un nouvel élément « {schema} »',
  },
  labelsLegend: { en: 'Labels', 'fr-ca': 'Libellés' },
  descriptionsLegend: { en: 'Descriptions', 'fr-ca': 'Descriptions' },
  addAnotherValue: { en: '+ Add another value', 'fr-ca': '+ Ajouter une autre valeur' },
  removeValue: { en: 'Remove', 'fr-ca': 'Supprimer' },
  createItemButton: { en: 'Create item', 'fr-ca': "Créer l'élément" },
  datatypeLabel: { en: 'datatype:', 'fr-ca': 'type de données :' },
  qualifiersLegend: { en: 'Qualifiers', 'fr-ca': 'Qualificatifs' },
  noParserHint: {
    en: '— no dedicated parser registered yet for this datatype; accepting plain text (e.g. a QID such as "Q100" for a wikibase-item reference).',
    'fr-ca':
      "— aucun analyseur dédié n'est encore enregistré pour ce type de données; le texte brut est accepté (par exemple, un QID comme « Q100 » pour une référence wikibase-item).",
  },
  errorPageTitle: {
    en: 'Error — Atlantic Commons Item Importer',
    'fr-ca': "Erreur — Importateur d'éléments Atlantic Commons",
  },
  errorHeading: { en: 'Error', 'fr-ca': 'Erreur' },
  unknownSchema: { en: 'Unknown schema "{id}".', 'fr-ca': 'Schéma inconnu « {id} ».' },
  invalidCsrf: {
    en: 'Invalid or missing CSRF token. Please reload the form and try again.',
    'fr-ca': 'Jeton CSRF invalide ou manquant. Veuillez recharger le formulaire et réessayer.',
  },
  resultPageTitle: {
    en: 'Submission result — Atlantic Commons Item Importer',
    'fr-ca': "Résultat de la soumission — Importateur d'éléments Atlantic Commons",
  },
  submitted: { en: 'Submitted', 'fr-ca': 'Soumis' },
  submissionFailed: { en: 'Submission failed', 'fr-ca': 'Échec de la soumission' },
  payloadHeading: { en: 'Payload sent to /api/items', 'fr-ca': 'Charge utile envoyée à /api/items' },
  responseHeading: { en: 'Response from /api/items', 'fr-ca': 'Réponse de /api/items' },
  existingItemOption: { en: 'Existing item', 'fr-ca': 'Élément existant' },
  createNewOption: { en: 'Create new', 'fr-ca': 'Créer un nouveau' },
  newItemLegend: { en: 'New {schema}', 'fr-ca': 'Nouveau {schema}' },
} as const satisfies Record<string, Record<UiLang, string>>;

export type StringKey = keyof typeof strings;

/**
 * The full bilingual dictionary, exposed so it can be embedded in each
 * rendered page for `public/js/lang-switch.js` to consult client-side: the
 * UI language now lives in the browser's localStorage (DESIGN.md §9), so
 * after the initial server-rendered guess, switching or re-applying a
 * stored preference happens by re-running this same lookup in the browser
 * rather than round-tripping to the server.
 */
export const ALL_STRINGS: Record<StringKey, Record<UiLang, string>> = strings;

export function translator(lang: UiLang): (key: StringKey, vars?: Record<string, string>) => string {
  return (key, vars = {}) => {
    let text: string = strings[key][lang];
    for (const [name, value] of Object.entries(vars)) {
      text = text.replaceAll(`{${name}}`, value);
    }
    return text;
  };
}
