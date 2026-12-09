// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';

import { applySpellcheck, resolveSpellcheckAttribute } from '../editor-spellcheck';

describe('resolveSpellcheckAttribute', () => {
  it('maps the boolean setting to a DOM attribute value', () => {
    expect(resolveSpellcheckAttribute(true)).toBe('true');
    expect(resolveSpellcheckAttribute(false)).toBe('false');
  });
});

describe('applySpellcheck', () => {
  it('writes the attribute onto the target element', () => {
    const el = document.createElement('div');
    applySpellcheck(el, false);
    expect(el.getAttribute('spellcheck')).toBe('false');

    applySpellcheck(el, true);
    expect(el.getAttribute('spellcheck')).toBe('true');
  });

  it('ignores a missing target instead of throwing', () => {
    expect(() => applySpellcheck(null, true)).not.toThrow();
    expect(() => applySpellcheck(undefined, false)).not.toThrow();
  });
});
