import type { CreateSpec, DatatypeParser, ParseContext, ParsedValue } from './types';
import { ValidationError } from './types';

const QID_RE = /^Q[1-9]\d*$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseQid(raw: string, ctx: ParseContext): ParsedValue {
  const id = raw.trim();
  if (!QID_RE.test(id)) {
    throw new ValidationError(`"${raw}" is not a valid item id (expected something like "Q100") for ${ctx.pid}.`);
  }
  return { snakType: 'value', dataValue: { type: 'wikibase-entityid', value: { id } } };
}

/**
 * Shape-validates (but does not create) an inline `{ create: {...} } ` object.
 * Per DESIGN.md §5.3, this only checks:
 *  - inline creation is actually permitted for this property,
 *  - the referenced schema (explicit `create.schema`, or the property's
 *    configured `inlineSchema` default) exists and is consistent,
 *  - the basic required fields (labels) are present.
 * Deep validation of `create.properties` against the nested schema's own
 * property specs happens when the resolver recurses into this node (see
 * src/resolver/itemResolver.ts) — not here, to avoid this parser depending
 * on the parser registry (which depends on this file) and to let the
 * resolver treat every creation level uniformly.
 */
function parseCreateSpec(raw: unknown, ctx: ParseContext): ParsedValue {
  if (!ctx.property?.allowInlineCreation) {
    throw new ValidationError(`Inline item creation is not permitted for ${ctx.pid}.`);
  }
  if (!isPlainObject(raw)) {
    throw new ValidationError(`"create" must be an object for ${ctx.pid}.`);
  }

  const explicitSchema = typeof raw.schema === 'string' ? raw.schema : undefined;
  const defaultSchema = ctx.property.inlineSchema;
  if (explicitSchema && defaultSchema && explicitSchema !== defaultSchema) {
    throw new ValidationError(
      `"create.schema" ("${explicitSchema}") does not match the schema configured for ${ctx.pid} ("${defaultSchema}").`,
    );
  }
  const schemaId = explicitSchema ?? defaultSchema;
  if (!schemaId) {
    throw new ValidationError(`No inline schema is configured for ${ctx.pid}; cannot validate "create".`);
  }
  if (ctx.schemas && !ctx.schemas.get(schemaId)) {
    throw new ValidationError(`Inline schema "${schemaId}" referenced by ${ctx.pid} does not exist.`);
  }

  const labelsRaw = raw.labels;
  if (labelsRaw !== undefined && !isPlainObject(labelsRaw)) {
    throw new ValidationError(`"create.labels" must be an object of language -> label for ${ctx.pid}.`);
  }
  const labels: Record<string, string> | undefined = isPlainObject(labelsRaw)
    ? Object.fromEntries(
        Object.entries(labelsRaw).map(([lang, value]) => {
          if (typeof value !== 'string') {
            throw new ValidationError(`"create.labels.${lang}" must be a string for ${ctx.pid}.`);
          }
          return [lang, value];
        }),
      )
    : undefined;

  const descriptionsRaw = raw.descriptions;
  if (descriptionsRaw !== undefined && !isPlainObject(descriptionsRaw)) {
    throw new ValidationError(`"create.descriptions" must be an object of language -> description for ${ctx.pid}.`);
  }
  const descriptions: Record<string, string> | undefined = isPlainObject(descriptionsRaw)
    ? Object.fromEntries(
        Object.entries(descriptionsRaw).map(([lang, value]) => {
          if (typeof value !== 'string') {
            throw new ValidationError(`"create.descriptions.${lang}" must be a string for ${ctx.pid}.`);
          }
          return [lang, value];
        }),
      )
    : undefined;

  const propertiesRaw = raw.properties;
  if (propertiesRaw !== undefined && !isPlainObject(propertiesRaw)) {
    throw new ValidationError(`"create.properties" must be an object for ${ctx.pid}.`);
  }

  const localId = typeof raw.$id === 'string' ? raw.$id : undefined;

  const createSpec: CreateSpec = {
    localId,
    schemaId,
    labels,
    descriptions,
    properties: isPlainObject(propertiesRaw) ? propertiesRaw : undefined,
  };

  return { snakType: 'pending-create', createSpec };
}

export const wikibaseItemParser: DatatypeParser = {
  datatype: 'wikibase-item',
  formInputType: 'item-picker',

  async parse(raw: unknown, ctx: ParseContext): Promise<ParsedValue> {
    if (typeof raw === 'string') {
      return parseQid(raw, ctx);
    }

    if (!isPlainObject(raw)) {
      throw new ValidationError(
        `Expected a QID string, { id }, { label }, { "$ref" }, or { create } for ${ctx.pid}.`,
      );
    }

    if (typeof raw.id === 'string') {
      return parseQid(raw.id, ctx);
    }

    if (typeof raw.$ref === 'string') {
      const refId = raw.$ref.trim();
      if (!refId) {
        throw new ValidationError(`"$ref" must be a non-empty string for ${ctx.pid}.`);
      }
      return { snakType: 'pending-ref', refId };
    }

    if (typeof raw.label === 'string') {
      const label = raw.label.trim();
      if (!label) {
        throw new ValidationError(`"label" must be a non-empty string for ${ctx.pid}.`);
      }
      return { snakType: 'pending-label', searchLabel: label };
    }

    if ('create' in raw) {
      return parseCreateSpec(raw.create, ctx);
    }

    throw new ValidationError(
      `Expected a QID string, { id }, { label }, { "$ref" }, or { create } for ${ctx.pid}.`,
    );
  },

  async format(value: ParsedValue): Promise<string> {
    if (value.snakType === 'value' && isPlainObject(value.dataValue?.value)) {
      const id = (value.dataValue?.value as { id?: unknown }).id;
      if (typeof id === 'string') return id;
    }
    if (value.snakType === 'pending-create') {
      return `(will create: ${value.createSpec?.labels?.en ?? value.createSpec?.schemaId ?? 'new item'})`;
    }
    if (value.snakType === 'pending-label') {
      return `(resolve by label: "${value.searchLabel ?? ''}")`;
    }
    if (value.snakType === 'pending-ref') {
      return `(reference: $${value.refId ?? ''})`;
    }
    return '';
  },
};
