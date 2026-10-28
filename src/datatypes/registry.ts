import type { DatatypeParser } from './types';
import { stringParser } from './string';
import { urlParser } from './url';
import { wikibaseItemParser } from './wikibaseItem';

export const parserRegistry: Record<string, DatatypeParser> = {
  string: stringParser,
  url: urlParser,
  'wikibase-item': wikibaseItemParser,
};

export function getParser(datatype: string): DatatypeParser {
  const parser = parserRegistry[datatype];
  if (!parser) {
    throw new Error(`No datatype parser registered for "${datatype}".`);
  }
  return parser;
}
