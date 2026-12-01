/**
 * 「排版与阅读」设置的全局 CSS 变量。
 *
 * 字体 / 字号 / 行高由设置面板统一控制，写入 :root 后供全应用继承：
 * 编辑器、左侧目录树、右侧大纲、AI Dock 都引用同一组 --mk-font-* 变量，
 * 各组件在变量缺失时回退到自己的默认值。
 */

export interface TypographySettings {
  fontSize: number;
  fontFamily: string;
  lineHeight: number;
}

export function applyTypographyVars(
  settings: TypographySettings,
  root: HTMLElement = document.documentElement,
) {
  root.style.setProperty('--mk-font-size', `${settings.fontSize}px`);
  root.style.setProperty('--mk-font-family', settings.fontFamily);
  root.style.setProperty('--mk-line-height', String(settings.lineHeight));
}
