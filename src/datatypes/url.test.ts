import { describe, expect, it } from 'vitest';
import { urlParser } from './url';
import { ValidationError } from './types';

describe('urlParser', () => {
  it('accepts a well-formed URL', async () => {
    await expect(urlParser.parse('https://atlanticcommons.ca/', { pid: 'P1' })).resolves.toEqual({
      snakType: 'value',
      dataValue: { type: 'string', value: 'https://atlanticcommons.ca/' },
    });
  });

  it('rejects a malformed URL', async () => {
    await expect(urlParser.parse('not a url', { pid: 'P1' })).rejects.toThrow(ValidationError);
  });

  it('rejects non-string input', async () => {
    await expect(urlParser.parse(42, { pid: 'P1' })).rejects.toThrow(ValidationError);
  });

  it('formats a parsed value back to a plain string', async () => {
    const parsed = await urlParser.parse('https://atlanticcommons.ca/', { pid: 'P1' });
    await expect(urlParser.format(parsed, { pid: 'P1' })).resolves.toBe('https://atlanticcommons.ca/');
  });
});
