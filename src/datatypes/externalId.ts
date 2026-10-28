import type { DatatypeParser, ParseContext, ParsedValue } from './types';
import { ValidationError } from './types';

function escapeRegExp(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Turns a formatter URL template (with a literal "$1" placeholder) into a
 *  regex that captures whatever stands in for "$1" in a real URL. */
function regexFromFormatterUrl(formatterUrl: string): RegExp {
  const pattern = escapeRegExp(formatterUrl).replaceAll('\\$1', '(.+)');
  return new RegExp(`^${pattern}$`);
}

function extractIdFromUrl(
  input: string,
  formatterUrl: string | undefined,
  extraPatterns: readonly string[] | undefined,
): string | undefined {
  if (formatterUrl) {
    const match = input.match(regexFromFormatterUrl(formatterUrl));
    if (match?.[1]) return match[1];
  }
  for (const pattern of extraPatterns ?? []) {
    const match = input.match(new RegExp(pattern));
    if (match?.[1]) return match[1];
  }
  return undefined;
}

/**
 * External-id properties (ORCID, VIAF, YouTube video id, ...) accept either
 * a bare id or a full URL pasted from the browser address bar; see
 * DESIGN.md §5.2. The property's formatter URL (and, as a fallback, the
 * schema's `urlPatterns`) is used to strip a URL back down to the id, and
 * the property's format-regex constraint (if any) validates the result.
 *
 * Both lookups go through `ctx.wikibase.getPropertyMetadata` and are
 * skipped gracefully when no Wikibase client is available on the context
 * (e.g. a bare id submitted with no live wiki to check against) — a URL
 * input with no way to resolve it still fails with a clear error.
 */
export const externalIdParser: DatatypeParser = {
  datatype: 'external-id',
  formInputType: 'text',

  async parse(raw: unknown, ctx: ParseContext): Promise<ParsedValue> {
    const input = typeof raw === 'string' ? raw.trim() : '';
    if (!input) {
      throw new ValidationError(`Expected a non-empty external id for ${ctx.pid}.`);
    }

    const metadata = ctx.wikibase ? await ctx.wikibase.getPropertyMetadata(ctx.pid) : undefined;
    const propertyLabel = metadata?.label ? ` (${metadata.label})` : '';

    let id = input;
    if (/^https?:\/\//i.test(input)) {
      const extracted = extractIdFromUrl(input, metadata?.formatterUrl, ctx.property?.urlPatterns);
      if (!extracted) {
        throw new ValidationError(
          `Could not extract an id from "${input}" for ${ctx.pid}${propertyLabel} — paste just the id instead.`,
        );
      }
      id = extracted;
    }

    if (metadata?.formatRegex && !new RegExp(metadata.formatRegex).test(id)) {
      throw new ValidationError(`"${id}" doesn't match the expected format for ${ctx.pid}${propertyLabel}.`);
    }

    return { snakType: 'value', dataValue: { type: 'string', value: id } };
  },

  async format(value: ParsedValue): Promise<string> {
    return typeof value.dataValue?.value === 'string' ? value.dataValue.value : '';
  },
};
