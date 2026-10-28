export interface ParseContext {
  pid: string;
}

export type SnakType = 'value' | 'somevalue' | 'novalue';

export interface ParsedValue {
  snakType: SnakType;
  dataValue?: {
    type: string;
    value: unknown;
  };
}

export interface DatatypeParser {
  datatype: string;
  formInputType: 'text' | 'select' | 'date' | 'number' | 'coordinate' | 'file' | 'item-picker';
  multiline?: boolean;

  parse(raw: unknown, ctx: ParseContext): Promise<ParsedValue>;
  format(value: ParsedValue, ctx: ParseContext): Promise<string>;
}

export class ValidationError extends Error {}
