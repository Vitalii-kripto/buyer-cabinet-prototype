import { describe, expect, it } from 'vitest';
import { parsePrice } from './employee-price';

describe('employee price input in RUB -> integer kopecks', () => {
  it.each([
    ['0', 0],
    ['0,01', 1],
    ['12,3', 1230],
    ['123.45', 12345],
    [' 001,09 ', 109],
    ['1000000000', 100000000000],
  ])('parses %s exactly', (raw, expected) =>
    expect(parsePrice(raw)).toBe(expected),
  );
  it.each([
    '',
    '-1',
    '+1',
    '1e3',
    '1,234',
    '1.234',
    '1,',
    '1.',
    '1 000',
    'NaN',
    'Infinity',
    '1000000000.01',
    '99999999999999999999999999',
  ])('rejects %s', (raw) => expect(parsePrice(raw)).toBeNull());
});
