import type { DatatypeParser } from './types';
import { stringParser } from './string';
import { urlParser } from './url';
import { wikibaseItemParser } from './wikibaseItem';
import { externalIdParser } from './externalId';

export const parserRegistry: Record<string, DatatypeParser> = {
  string: stringParser,
  url: urlParser,
  'wikibase-item': wikibaseItemParser,
  'external-id': externalIdParser,
};

export function getParser(datatype: string): DatatypeParser {
  const parser = parserRegistry[datatype];
  if (!parser) {
    throw new Error(`No datatype parser registered for "${datatype}".`);
  }
  return parser;
}
