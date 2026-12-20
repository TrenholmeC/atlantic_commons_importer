import { parserRegistry } from '../../datatypes/registry';
import type { DatatypeParser } from '../../datatypes/types';
import { pickLocalized, type StringKey, type UiLang } from '../../i18n/translations';
import type { SchemaRegistry } from '../../schema/loadSchemas';
import type { Cardinality, ItemSchema, LocalizedText, PropertySpec, QualifierSpec } from '../../schema/schemaTypes';

/**
 * Builds the schema-driven "properties" portion of the create-item form
 * (DESIGN.md §9 / docs/web-form.md) as a raw HTML string, rather than as
 * eta template markup: the inline-item-creation feature needs one level
 * of recursion (an `allowInlineCreation` field's nested sub-form is itself
 * built from another schema's own fields — see `RenderedInlineForm`
 * below), which is far more natural to express as an ordinary recursive
 * TypeScript function than as Eta template logic. `src/views/form.eta`
 * injects the result verbatim via `<%~ it.fieldsHtml %>`; everything else
 * about the page (doctype, labels/descriptions, submit button, scripts)
 * stays in that template, unchanged.
 */

export type Translator = (key: StringKey, vars?: Record<string, string>) => string;

export interface RenderedValueMeta {
  formInputType: DatatypeParser['formInputType'];
  /** Whether a real parser is registered for this field's datatype — distinct
   *  from formInputType, since a registered parser can itself declare 'text'
   *  (e.g. external-id). Drives the "no dedicated parser yet" hint below. */
  hasParser: boolean;
  repeatable: boolean;
  /** Number of empty slots to render for the no-JS fallback. */
  initialSlots: number;
}

export interface RenderedQualifierField extends QualifierSpec, RenderedValueMeta {}

/**
 * The nested sub-form for an `allowInlineCreation` field's inline schema,
 * rendered one level deep only (DESIGN.md §9 / docs/web-form.md "Inline
 * item creation"): `fields` is built from the inline schema's own
 * properties with inline creation disabled, so a self-referential schema
 * (e.g. `song`'s own "part of" also allowing inline `song` creation)
 * can't recurse any further — those nested fields always render as plain
 * existing-item inputs.
 */
export interface RenderedInlineForm {
  schemaId: string;
  schemaLabel: LocalizedText;
  labelLanguages: readonly string[];
  fields: RenderedField[];
}

export interface RenderedField extends PropertySpec, RenderedValueMeta {
  /**
   * Rendered qualifier sub-fields for this property (empty if it declares
   * none). Always rendered with the `{ value, qualifiers }` wrapper
   * markup now, regardless of whether the property itself is repeatable
   * (docs/web-form.md "Repeatable *and* qualified properties").
   */
  qualifierFields: RenderedQualifierField[];
  /** Present when this property allows inline creation — see `RenderedInlineForm`. */
  inlineForm?: RenderedInlineForm;
}

export function computeValueMeta(datatype: string, cardinality: Cardinality): RenderedValueMeta {
  const repeatable = cardinality.max === null || cardinality.max > 1;
  const cap = cardinality.max === null ? Infinity : cardinality.max;
  const initialSlots = repeatable ? Math.min(Math.max(1, cardinality.min), cap) : 1;
  const parser = parserRegistry[datatype];
  return {
    formInputType: parser?.formInputType ?? 'text',
    hasParser: parser !== undefined,
    repeatable,
    initialSlots,
  };
}

/**
 * A nested field the owning schema already sets automatically: `ownerSchema`
 * declares an `impliedStatements` entry whose `subjectRef` is `prop.pid`
 * itself (docs/schema-format.md) — i.e. one that resolves its subject to
 * *this* inline-created item — so that entry's own `pid` will be written
 * onto the new item as soon as the whole tree is created, regardless of
 * what the sub-form says. Showing it as an editable field would be
 * redundant at best (or actively misleading, if someone fills in a value
 * that then gets silently overwritten) — see docs/web-form.md "Inline
 * item creation".
 */
function impliedPidsForInlineCreate(ownerSchema: ItemSchema, prop: PropertySpec): Set<string> {
  return new Set((ownerSchema.impliedStatements ?? []).filter((decl) => decl.subjectRef === prop.pid).map((decl) => decl.pid));
}

/**
 * `allowInline` caps recursion at one level: true for a schema's own
 * top-level properties, false when building a `RenderedInlineForm`'s
 * nested `fields`, so a nested field's own `allowInlineCreation` is
 * simply ignored rather than expanding into a second nested sub-form.
 * `ownerSchema` is whichever schema `prop` is declared on — needed only
 * to compute `impliedPidsForInlineCreate()` above when `prop` itself
 * turns out to allow inline creation.
 */
export function toRenderedField(prop: PropertySpec, registry: SchemaRegistry, allowInline: boolean, ownerSchema: ItemSchema): RenderedField {
  const meta = computeValueMeta(prop.datatype, prop.cardinality);
  const qualifierFields: RenderedQualifierField[] = (prop.qualifiers ?? []).map((q) => ({
    ...q,
    ...computeValueMeta(q.datatype, q.cardinality),
  }));

  let inlineForm: RenderedInlineForm | undefined;
  if (allowInline && prop.allowInlineCreation && prop.inlineSchema) {
    const inlineSchema = registry.get(prop.inlineSchema);
    if (inlineSchema) {
      const impliedPids = impliedPidsForInlineCreate(ownerSchema, prop);
      inlineForm = {
        schemaId: inlineSchema.id,
        schemaLabel: inlineSchema.label,
        labelLanguages: inlineSchema.labelLanguages,
        fields: inlineSchema.properties
          .filter((p) => !impliedPids.has(p.pid))
          .map((p) => toRenderedField(p, registry, false, inlineSchema)),
      };
    }
  }

  return { ...prop, ...meta, qualifierFields, ...(inlineForm ? { inlineForm } : {}) };
}

/** The clone-time index placeholder `public/js/repeatable-field.js` substitutes a real running index for. */
const IDX = '__IDX__';

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Turns a bracket-notation `name=` path (e.g. `properties[P32][0][create][properties][P33]`) into a flat string safe to use as a `data-pid` identifier. */
function sanitizeId(bracketPath: string): string {
  return bracketPath.replace(/\[/g, '-').replace(/\]/g, '');
}

function labelDataAttrs(labels: Record<string, string>): string {
  const fr = labels['fr-ca'] ?? '';
  return `data-label-en="${escapeHtml(labels.en)}" data-label-fr-ca="${escapeHtml(fr)}"`;
}

function inputType(formInputType: RenderedValueMeta['formInputType']): string {
  return formInputType === 'number' ? 'number' : formInputType === 'date' ? 'date' : 'text';
}

function datatypeHint(field: RenderedValueMeta & { datatype: string }, t: Translator): string {
  return (
    `<div class="hint"><span data-i18n="datatypeLabel">${t('datatypeLabel')}</span> ${escapeHtml(field.datatype)}` +
    (field.hasParser ? '' : ` <span data-i18n="noParserHint">${t('noParserHint')}</span>`) +
    `</div>`
  );
}

/**
 * One qualifier's own sub-fieldset. `valuePrefix` is the *full* bracket
 * path up to and including the owning property (e.g. `properties[P33]`
 * for a top-level field, or `properties[P32][0][create][properties][P33]`
 * for a nested one); `groupIdBase` is a separate, already-flat/unique
 * string for `data-pid` purposes (bracket paths aren't valid there) —
 * namespaced by the value-row index too, so it stays unique across rows
 * of a repeatable qualified field.
 */
function renderQualifierGroup(
  valuePrefix: string,
  groupIdBase: string,
  rowIdx: string,
  q: RenderedQualifierField,
  lang: UiLang,
  t: Translator,
): string {
  const groupId = `${groupIdBase}-${rowIdx}-q-${q.pid}`;
  const namePrefix = `${valuePrefix}[${rowIdx}][qualifiers][${q.pid}]`;
  const legend = `<legend><span ${labelDataAttrs(q.labels)}>${escapeHtml(q.labels[lang] ?? q.labels.en)}</span> (${q.pid})</legend>`;

  if (!q.repeatable) {
    return (
      `<fieldset class="qualifier-group">${legend}` +
      `<div class="value-row"><input type="text" name="${namePrefix}[]" /></div>` +
      `</fieldset>`
    );
  }

  const slots = Array.from(
    { length: q.initialSlots },
    () => `<div class="value-row"><input type="text" name="${namePrefix}[]" /></div>`,
  ).join('');
  return (
    `<fieldset class="qualifier-group">${legend}` +
    `<div class="repeat-group" data-pid="${groupId}">${slots}</div>` +
    `<template data-pid="${groupId}"><div class="value-row"><input type="text" name="${namePrefix}[]" />` +
    `<button type="button" class="remove-value-btn" data-i18n="removeValue">${t('removeValue')}</button></div></template>` +
    `<button type="button" class="add-value-btn" data-pid="${groupId}" data-i18n="addAnotherValue">${t('addAnotherValue')}</button>` +
    `</fieldset>`
  );
}

/** The nested create-item sub-form for one value-row of an `allowInlineCreation` field — a sibling of that row's `.value-row`, not nested inside it, so the toggle radios stay in the flex row while the (often multi-line) sub-form lays out normally below. */
function renderInlineCreateForm(ownerPid: string, rowIdx: string, inlineForm: RenderedInlineForm, lang: UiLang, t: Translator): string {
  const createPrefix = `properties[${ownerPid}][${rowIdx}][create]`;

  const labelsFields = inlineForm.labelLanguages
    .map(
      (langCode) =>
        `<label class="lang-field"><span class="lang-code">${escapeHtml(langCode)}</span>` +
        `<input type="text" name="${createPrefix}[labels][${langCode}]" /></label>`,
    )
    .join('');
  const descriptionsFields = inlineForm.labelLanguages
    .map(
      (langCode) =>
        `<label class="lang-field"><span class="lang-code">${escapeHtml(langCode)}</span>` +
        `<input type="text" name="${createPrefix}[descriptions][${langCode}]" /></label>`,
    )
    .join('');

  const nestedFieldsHtml = inlineForm.fields.map((f) => renderNestedField(f, lang, t, createPrefix)).join('');

  return (
    // No `hidden` attribute here — without JS both sections must stay
    // visible (whichever one the user actually fills in wins, per
    // formPayload.ts's normalization); public/js/inline-create-toggle.js
    // adds/removes `hidden` once it knows JS is actually running.
    `<fieldset class="inline-create-form" data-role="inline-create-form">` +
    `<legend data-i18n="newItemLegend" data-i18n-vars="${escapeHtml(JSON.stringify({ schema: inlineForm.schemaLabel }))}">` +
    `${t('newItemLegend', { schema: pickLocalized(inlineForm.schemaLabel, lang) })}</legend>` +
    `<fieldset><legend data-i18n="labelsLegend">${t('labelsLegend')}</legend>${labelsFields}</fieldset>` +
    `<fieldset><legend data-i18n="descriptionsLegend">${t('descriptionsLegend')}</legend>${descriptionsFields}</fieldset>` +
    nestedFieldsHtml +
    `</fieldset>`
  );
}

/** One full value-row (plus its qualifiers/inline-create sections) of a field that needs the `{ value, qualifiers? }` wrapper shape. */
function renderWrappedRow(
  field: RenderedField,
  lang: UiLang,
  t: Translator,
  rowIdx: string,
  options: { required: boolean; removable: boolean },
): string {
  const valueName = `properties[${field.pid}][${rowIdx}][value]`;
  const existingInput = `<input type="${inputType(field.formInputType)}" name="${valueName}" ${options.required ? 'required' : ''} />`;

  const toggleName = `inline-toggle-${field.pid}-${rowIdx}`;
  const rowContentHtml = field.inlineForm
    ? `<label class="inline-create-option"><input type="radio" name="${toggleName}" value="existing" checked data-role="inline-create-radio" /> ` +
      `<span data-i18n="existingItemOption">${t('existingItemOption')}</span> ${existingInput}</label>` +
      `<label class="inline-create-option"><input type="radio" name="${toggleName}" value="create" data-role="inline-create-radio" /> ` +
      `<span data-i18n="createNewOption">${t('createNewOption')}</span></label>`
    : existingInput;

  const removeBtn = options.removable
    ? `<button type="button" class="remove-value-btn" data-i18n="removeValue">${t('removeValue')}</button>`
    : '';

  const inlineCreateFormHtml = field.inlineForm ? renderInlineCreateForm(field.pid, rowIdx, field.inlineForm, lang, t) : '';

  const qualifiersHtml =
    field.qualifierFields.length > 0
      ? `<fieldset class="qualifiers"><legend data-i18n="qualifiersLegend">${t('qualifiersLegend')}</legend>` +
        field.qualifierFields.map((q) => renderQualifierGroup(`properties[${field.pid}]`, field.pid, rowIdx, q, lang, t)).join('') +
        `</fieldset>`
      : '';

  return `<div class="value-row">${rowContentHtml}${removeBtn}</div>${inlineCreateFormHtml}${qualifiersHtml}`;
}

/**
 * A nested (one-level-deep) sub-form field: the simpler, original rendering
 * rules — plain value or plain repeat-group, with qualifier UI only when
 * non-repeatable (docs/web-form.md) — and never its own inline-create
 * toggle (`allowInline: false` when it was built — see `toRenderedField`).
 *
 * Deliberately never renders the HTML `required` attribute, unlike a
 * top-level field: this field lives inside an `.inline-create-form` that
 * starts out `hidden` whenever "existing item" (the default) is selected
 * (`public/js/inline-create-toggle.js`) — a `required` field inside a
 * hidden container can't be focused to show the native validation bubble,
 * which browsers treat as a hard error that blocks the whole form from
 * submitting at all ("An invalid form control ... is not focusable"),
 * even though the browser itself hid it. The server's own validation
 * (`/api/items`) still enforces `cardinality.min` exactly the same either
 * way, so nothing is actually left unchecked — only the instant
 * client-side feedback is traded for a round trip. The `*` in the legend
 * still indicates which nested fields are required, for whenever "create
 * new" is actually used.
 */
function renderNestedField(field: RenderedField, lang: UiLang, t: Translator, namePrefix: string): string {
  const legend = `<legend><span ${labelDataAttrs(field.labels)}>${escapeHtml(field.labels[lang] ?? field.labels.en)}</span> (${field.pid})${field.cardinality.min > 0 ? ' *' : ''}</legend>`;

  const valuePrefix = `${namePrefix}[properties][${field.pid}]`;
  const flatIdBase = sanitizeId(valuePrefix);

  let body: string;
  if (!field.repeatable && field.qualifierFields.length > 0) {
    const valueName = `${valuePrefix}[0][value]`;
    body =
      `<div class="value-row"><input type="${inputType(field.formInputType)}" name="${valueName}" /></div>` +
      `<fieldset class="qualifiers"><legend data-i18n="qualifiersLegend">${t('qualifiersLegend')}</legend>` +
      field.qualifierFields.map((q) => renderQualifierGroup(valuePrefix, flatIdBase, '0', q, lang, t)).join('') +
      `</fieldset>`;
  } else if (!field.repeatable) {
    const valueName = `${valuePrefix}[]`;
    body = `<div class="value-row"><input type="${inputType(field.formInputType)}" name="${valueName}" /></div>`;
  } else {
    const groupId = flatIdBase;
    const valueName = `${valuePrefix}[]`;
    const slots = Array.from(
      { length: field.initialSlots },
      () => `<div class="value-row"><input type="text" name="${valueName}" /></div>`,
    ).join('');
    body =
      `<div class="repeat-group" data-pid="${groupId}">${slots}</div>` +
      `<template data-pid="${groupId}"><div class="value-row"><input type="text" name="${valueName}" />` +
      `<button type="button" class="remove-value-btn" data-i18n="removeValue">${t('removeValue')}</button></div></template>` +
      `<button type="button" class="add-value-btn" data-pid="${groupId}" data-i18n="addAnotherValue">${t('addAnotherValue')}</button>`;
  }

  return `<fieldset data-pid="${field.pid}" data-repeatable="${field.repeatable ? '1' : '0'}">${legend}${body}${datatypeHint(field, t)}</fieldset>`;
}

/** One top-level field, including the new repeatable-and-qualified(-and-inline-creatable) case (docs/web-form.md). */
function renderTopLevelField(field: RenderedField, lang: UiLang, t: Translator): string {
  const legend = `<legend><span ${labelDataAttrs(field.labels)}>${escapeHtml(field.labels[lang] ?? field.labels.en)}</span> (${field.pid})${field.cardinality.min > 0 ? ' *' : ''}</legend>`;

  const needsWrapper = field.qualifierFields.length > 0 || Boolean(field.inlineForm);

  let body: string;
  if (needsWrapper && !field.repeatable) {
    body = renderWrappedRow(field, lang, t, '0', { required: field.cardinality.min > 0, removable: false });
  } else if (needsWrapper) {
    const slots = Array.from({ length: field.initialSlots }, (_, i) =>
      renderWrappedRow(field, lang, t, String(i), { required: i === 0 && field.cardinality.min > 0, removable: false }),
    ).join('');
    body =
      // `data-next-index` tells public/js/repeatable-field.js the next free
      // row index to substitute for IDX when cloning — only needed here,
      // since a plain (unwrapped) repeat-group's values never carry an
      // index at all (see the plain-repeatable branch below).
      `<div class="repeat-group" data-pid="${field.pid}" data-next-index="${field.initialSlots}">${slots}</div>` +
      `<template data-pid="${field.pid}">${renderWrappedRow(field, lang, t, IDX, { required: false, removable: true })}</template>` +
      `<button type="button" class="add-value-btn" data-pid="${field.pid}" data-i18n="addAnotherValue">${t('addAnotherValue')}</button>`;
  } else if (!field.repeatable) {
    body = `<div class="value-row"><input type="${inputType(field.formInputType)}" name="properties[${field.pid}][]" ${field.cardinality.min > 0 ? 'required' : ''} /></div>`;
  } else {
    const slots = Array.from(
      { length: field.initialSlots },
      (_, i) =>
        `<div class="value-row"><input type="text" name="properties[${field.pid}][]" ${i === 0 && field.cardinality.min > 0 ? 'required' : ''} /></div>`,
    ).join('');
    body =
      `<div class="repeat-group" data-pid="${field.pid}">${slots}</div>` +
      `<template data-pid="${field.pid}"><div class="value-row"><input type="text" name="properties[${field.pid}][]" />` +
      `<button type="button" class="remove-value-btn" data-i18n="removeValue">${t('removeValue')}</button></div></template>` +
      `<button type="button" class="add-value-btn" data-pid="${field.pid}" data-i18n="addAnotherValue">${t('addAnotherValue')}</button>`;
  }

  return `<fieldset data-pid="${field.pid}" data-repeatable="${field.repeatable ? '1' : '0'}">${legend}${body}${datatypeHint(field, t)}</fieldset>`;
}

export function renderFieldsHtml(fields: RenderedField[], lang: UiLang, t: Translator): string {
  return fields.map((field) => renderTopLevelField(field, lang, t)).join('\n');
}
