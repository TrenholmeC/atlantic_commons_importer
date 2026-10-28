import type { WikibaseApiClient } from '../wikibase/apiClient';
import type { SchemaRegistry } from '../schema/loadSchemas';
import type { PropertySpec } from '../schema/schemaTypes';

/**
 * Context passed to every datatype parser's parse()/format().
 *
 * `pid` is the only field every parser can rely on (string.ts/url.ts consume
 * only that, and must keep working unmodified). The remaining fields are
 * optional, added for parsers that need to talk to Wikibase or recurse into
 * schemas (currently just `wikibase-item`, see src/datatypes/wikibaseItem.ts).
 */
export interface ParseContext {
  pid: string;
  /** For lookups (property metadata, search, etc.) against the live wiki. */
  wikibase?: WikibaseApiClient;
  /** For resolving named schemas referenced by inline `{ create: {...} } ` objects. */
  schemas?: SchemaRegistry;
  /** The full property spec this value is being parsed for, when available. */
  property?: PropertySpec;
}

/**
 * `value`/`somevalue`/`novalue` are the real Wikibase snak types. The
 * `pending-*` variants are internal placeholders produced by the
 * `wikibase-item` parser for shapes the resolver (not the parser) must
 * finish resolving — see DESIGN.md §5.3/§6.
 */
export type SnakType = 'value' | 'somevalue' | 'novalue' | 'pending-create' | 'pending-label' | 'pending-ref';

/** Shape validated (but not yet created) inline item, per DESIGN.md §5.3/§6. */
export interface CreateSpec {
  /** Optional local id so sibling properties can `{ "$ref": "..." }` the same inline item. */
  localId?: string;
  schemaId: string;
  labels?: Record<string, string>;
  descriptions?: Record<string, string>;
  /** Raw, not-yet-parsed property payload for the nested item — the resolver parses it
   *  recursively against `schemaId`'s own property specs. */
  properties?: Record<string, unknown>;
}

export interface ParsedValue {
  snakType: SnakType;
  dataValue?: {
    type: string;
    value: unknown;
  };
  /** Present when snakType === 'pending-create'. */
  createSpec?: CreateSpec;
  /** Present when snakType === 'pending-label': a label to disambiguate via search. */
  searchLabel?: string;
  /** Present when snakType === 'pending-ref': the local `$id` being referenced. */
  refId?: string;
}

export interface DatatypeParser {
  datatype: string;
  formInputType: 'text' | 'select' | 'date' | 'number' | 'coordinate' | 'file' | 'item-picker';
  multiline?: boolean;

  parse(raw: unknown, ctx: ParseContext): Promise<ParsedValue>;
  format(value: ParsedValue, ctx: ParseContext): Promise<string>;
}

export class ValidationError extends Error {}
