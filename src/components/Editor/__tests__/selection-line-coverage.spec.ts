import { describe, expect, it } from 'vitest';
import { isWholeLineSelected } from '../selection-line-coverage';

describe('isWholeLineSelected', () => {
  it('treats a selection ending exactly at line end as whole-line', () => {
    expect(
      isWholeLineSelected({ selectionStart: 2, selectionEnd: 10, lineStart: 0, lineEnd: 10 }),
    ).toBe(true);
  });

  it('treats a selection crossing the newline as whole-line', () => {
    expect(
      isWholeLineSelected({ selectionStart: 3, selectionEnd: 18, lineStart: 0, lineEnd: 10 }),
    ).toBe(true);
  });

  it('does not treat a partial selection or collapsed caret as whole-line', () => {
    expect(
      isWholeLineSelected({ selectionStart: 2, selectionEnd: 6, lineStart: 0, lineEnd: 10 }),
    ).toBe(false);
    expect(
      isWholeLineSelected({ selectionStart: 5, selectionEnd: 5, lineStart: 0, lineEnd: 10 }),
    ).toBe(false);
  });

  it('does not count a line that the selection only starts after', () => {
    expect(
      isWholeLineSelected({ selectionStart: 12, selectionEnd: 20, lineStart: 0, lineEnd: 10 }),
    ).toBe(false);
  });
});
