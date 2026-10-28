import { describe, expect, it } from 'vitest';
import { CycleError, topologicalOrder } from './dependencyGraph';

describe('topologicalOrder', () => {
  it('orders a single node with no dependencies', () => {
    const order = topologicalOrder(new Map([['a', []]]));
    expect(order).toEqual(['a']);
  });

  it('puts dependencies before dependents', () => {
    const order = topologicalOrder(
      new Map([
        ['root', ['child']],
        ['child', []],
      ]),
    );
    expect(order).toEqual(['child', 'root']);
  });

  it('handles a diamond (shared dependency) without duplicating the shared node', () => {
    const order = topologicalOrder(
      new Map([
        ['root', ['a', 'b']],
        ['a', ['shared']],
        ['b', ['shared']],
        ['shared', []],
      ]),
    );
    expect(order.filter((n) => n === 'shared')).toHaveLength(1);
    expect(order.indexOf('shared')).toBeLessThan(order.indexOf('a'));
    expect(order.indexOf('shared')).toBeLessThan(order.indexOf('b'));
    expect(order.indexOf('a')).toBeLessThan(order.indexOf('root'));
    expect(order.indexOf('b')).toBeLessThan(order.indexOf('root'));
  });

  it('throws CycleError for a direct cycle', () => {
    expect(() =>
      topologicalOrder(
        new Map([
          ['a', ['b']],
          ['b', ['a']],
        ]),
      ),
    ).toThrow(CycleError);
  });

  it('throws CycleError for a self-referencing node', () => {
    expect(() => topologicalOrder(new Map([['a', ['a']]]))).toThrow(CycleError);
  });

  it('throws CycleError for an indirect cycle', () => {
    expect(() =>
      topologicalOrder(
        new Map([
          ['a', ['b']],
          ['b', ['c']],
          ['c', ['a']],
        ]),
      ),
    ).toThrow(CycleError);
  });
});
