import { describe, expect, it } from 'vitest';
import { stringParser } from './string';
import { ValidationError } from './types';

describe('stringParser', () => {
  it('parses and trims a non-empty string', async () => {
    await expect(stringParser.parse('  hello  ', { pid: 'P1' })).resolves.toEqual({
      snakType: 'value',
      dataValue: { type: 'string', value: 'hello' },
    });
  });

  it('rejects whitespace-only input', async () => {
    await expect(stringParser.parse('   ', { pid: 'P1' })).rejects.toThrow(ValidationError);
  });

  it('rejects non-string input', async () => {
    await expect(stringParser.parse(42, { pid: 'P1' })).rejects.toThrow(ValidationError);
  });

  it('formats a parsed value back to a plain string', async () => {
    const parsed = await stringParser.parse('hello', { pid: 'P1' });
    await expect(stringParser.format(parsed, { pid: 'P1' })).resolves.toBe('hello');
  });
});
