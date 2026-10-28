import type { DatatypeParser, ParseContext, ParsedValue } from './types';
import { ValidationError } from './types';

export const stringParser: DatatypeParser = {
  datatype: 'string',
  formInputType: 'text',

  async parse(raw: unknown, ctx: ParseContext): Promise<ParsedValue> {
    if (typeof raw !== 'string' || raw.trim().length === 0) {
      throw new ValidationError(`Expected a non-empty string for ${ctx.pid}.`);
    }
    return { snakType: 'value', dataValue: { type: 'string', value: raw.trim() } };
  },

  async format(value: ParsedValue): Promise<string> {
    return typeof value.dataValue?.value === 'string' ? value.dataValue.value : '';
  },
};
