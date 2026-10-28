import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadPropertyRegistry } from './propertyRegistry';

describe('loadPropertyRegistry', () => {
  it('loads the bundled properties.json into a pid -> { datatype, labels } map', () => {
    const registry = loadPropertyRegistry(path.join(__dirname, 'schemas'));
    expect(registry.get('P33')?.datatype).toBe('wikibase-item');
    expect(registry.get('P26')?.datatype).toBe('wikibase-item');
    expect(registry.get('P35')?.datatype).toBe('external-id');
    expect(registry.get('P35')?.labels).toEqual({ en: 'YouTube video ID', 'fr-ca': 'ID de vidéo YouTube' });
  });

  it('returns an empty registry when the directory has no properties.json', () => {
    const registry = loadPropertyRegistry(path.join(__dirname, '__fixtures__', 'duplicate'));
    expect(registry.size).toBe(0);
  });

  it('rejects a properties.json entry with an unrecognized datatype', () => {
    expect(() =>
      loadPropertyRegistry(path.join(__dirname, '__fixtures__', 'invalid-properties-file')),
    ).toThrow();
  });
});
