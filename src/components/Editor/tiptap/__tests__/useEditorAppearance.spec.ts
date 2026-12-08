// @vitest-environment happy-dom
import { describe, it, expect, beforeEach } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';

import { useSettingsStore } from '../../../../stores/settings';
import { applyTypographyVars } from '../../../../utils/typography';

describe('排版与阅读 typography vars', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    document.documentElement.removeAttribute('style');
  });

  it('applyTypographyVars writes --mk-font-* to :root and reacts to new values', () => {
    applyTypographyVars({
      fontFamily: 'Inter',
      fontSize: 18,
      lineHeight: 1.8,
      readingWidth: 'narrow',
    });

    const root = document.documentElement;
    expect(root.style.getPropertyValue('--mk-font-family')).toBe('Inter');
    expect(root.style.getPropertyValue('--mk-font-size')).toBe('18px');
    expect(root.style.getPropertyValue('--mk-line-height')).toBe('1.8');
    expect(root.style.getPropertyValue('--reading-width')).toBe('60vw');

    // 再次调用（设置变更）实时覆盖
    applyTypographyVars({
      fontFamily: 'Menlo',
      fontSize: 22,
      lineHeight: 2.0,
      readingWidth: 'wide',
    });
    expect(root.style.getPropertyValue('--mk-font-family')).toBe('Menlo');
    expect(root.style.getPropertyValue('--mk-font-size')).toBe('22px');
    expect(root.style.getPropertyValue('--mk-line-height')).toBe('2');
    expect(root.style.getPropertyValue('--reading-width')).toBe('95vw');
  });

  it('settings store init/applyTypography writes the current settings globally', () => {
    const settingsStore = useSettingsStore();
    settingsStore.settings.fontFamily = 'Georgia';
    settingsStore.settings.fontSize = 20;
    settingsStore.settings.lineHeight = 1.9;
    settingsStore.settings.readingWidth = 'wide';

    settingsStore.applyTypography();

    const root = document.documentElement;
    expect(root.style.getPropertyValue('--mk-font-family')).toBe('Georgia');
    expect(root.style.getPropertyValue('--mk-font-size')).toBe('20px');
    expect(root.style.getPropertyValue('--mk-line-height')).toBe('1.9');
    expect(root.style.getPropertyValue('--reading-width')).toBe('95vw');
  });
});
