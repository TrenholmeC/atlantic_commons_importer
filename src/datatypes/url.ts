import type { DatatypeParser, ParseContext, ParsedValue } from './types';
import { ValidationError } from './types';

export const urlParser: DatatypeParser = {
  datatype: 'url',
  formInputType: 'text',

  async parse(raw: unknown, ctx: ParseContext): Promise<ParsedValue> {
    const input = typeof raw === 'string' ? raw.trim() : '';
    try {
      new URL(input);
    } catch {
      throw new ValidationError(`"${String(raw)}" is not a valid URL for ${ctx.pid}.`);
    }
    return { snakType: 'value', dataValue: { type: 'string', value: input } };
  },

  async format(value: ParsedValue): Promise<string> {
    return typeof value.dataValue?.value === 'string' ? value.dataValue.value : '';
  },
};
