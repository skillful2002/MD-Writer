import { onBeforeUnmount, onMounted, watch } from 'vue';

import { useSettingsStore } from '../../../stores/settings';
import { applyTypographyVars } from '../../../utils/typography';

const customCssId = 'markdown-ed-custom-editor-css';
const hljsDarkCssId = 'hljs-dark-theme';

function injectCustomCSS(css: string) {
  let el = document.getElementById(customCssId) as HTMLStyleElement | null;
  if (!el) {
    el = document.createElement('style');
    el.id = customCssId;
    document.head.appendChild(el);
  }
  el.textContent = css;
}

function syncHljsTheme() {
  const isDark = document.documentElement.classList.contains('dark');
  let el = document.getElementById(hljsDarkCssId) as HTMLLinkElement | null;
  if (isDark) {
    if (!el) {
      el = document.createElement('link');
      el.id = hljsDarkCssId;
      el.rel = 'stylesheet';
      el.href = new URL('highlight.js/styles/github-dark.css', import.meta.url).href;
      document.head.appendChild(el);
    }
  } else {
    el?.remove();
  }
}

export function useEditorAppearance() {
  const settingsStore = useSettingsStore();
  const themeObserver = new MutationObserver(syncHljsTheme);

  // 排版与阅读的全局 CSS 变量现在由 settings store 统一维护（见 applyTypography），
  // 这里只需在挂载时补写一次，避免设置先于 store watcher 生效时遗漏。
  watch(() => settingsStore.settings.customEditorCSS, injectCustomCSS, { immediate: true });

  onMounted(() => {
    syncHljsTheme();
    applyTypographyVars(settingsStore.settings);
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class'],
    });
  });

  onBeforeUnmount(() => {
    themeObserver.disconnect();
  });
}
