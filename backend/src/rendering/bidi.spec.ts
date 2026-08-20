import { visualOrder, resolveDirections } from './bidi';

describe('resolveDirections', () => {
  it('classifies by script and inherits for neutral tokens', () => {
    expect(resolveDirections(['آج', 'value', '2024'], true)).toEqual(['rtl', 'ltr', 'ltr']);
    // leading neutral falls back to the paragraph direction
    expect(resolveDirections(['2024', 'آج'], true)).toEqual(['rtl', 'rtl']);
  });
});

describe('visualOrder', () => {
  it('leaves a pure LTR line untouched', () => {
    expect(visualOrder(['the', 'first', 'one'], false)).toEqual([0, 1, 2]);
  });

  it('reverses a pure RTL line', () => {
    expect(visualOrder(['آج', 'ہم', 'اس'], true)).toEqual([2, 1, 0]);
  });

  it('keeps a multi-word English run in order inside an RTL line', () => {
    // logical: یہ | the first one | ہے
    // visual L->R must be: ہے | the first one | یہ
    expect(visualOrder(['یہ', 'the', 'first', 'one', 'ہے'], true)).toEqual([4, 1, 2, 3, 0]);
  });

  it('reverses an embedded RTL run inside an LTR line', () => {
    // logical: value | آج ہم | now
    expect(visualOrder(['value', 'آج', 'ہم', 'now'], false)).toEqual([0, 2, 1, 3]);
  });

  it('is a no-op for a single token', () => {
    expect(visualOrder(['آج'], true)).toEqual([0]);
    expect(visualOrder([], true)).toEqual([]);
  });
});
