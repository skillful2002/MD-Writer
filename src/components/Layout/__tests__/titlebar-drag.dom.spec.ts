// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick } from 'vue';
import { createPinia, setActivePinia } from 'pinia';

vi.mock('../../../utils/platform', () => ({
  isMac: false,
  isWindows: true,
  isLinux: false,
  isModKey: (e: Event) => (e as MouseEvent).ctrlKey,
  formatShortcut: (s: string) => s,
}));

vi.mock('../../../composables/useUpdateChecker', () => ({
  useUpdateChecker: () => ({ hasUpdate: false, info: null }),
}));

const { emitMenuEventMock, emitWindowCloseRequestedMock, minimizeMock, toggleMaximizeMock } =
  vi.hoisted(() => ({
    emitMenuEventMock: vi.fn(async () => {}),
    emitWindowCloseRequestedMock: vi.fn(async () => {}),
    minimizeMock: vi.fn(async () => {}),
    toggleMaximizeMock: vi.fn(async () => {}),
  }));

vi.mock('../../../services/tauri/events', () => ({
  emitMenuEvent: emitMenuEventMock,
  emitWindowCloseRequested: emitWindowCloseRequestedMock,
}));

vi.mock('../../../services/tauri/window', () => ({
  minimizeCurrentWindow: minimizeMock,
  toggleCurrentWindowMaximize: toggleMaximizeMock,
}));

import TitleBar from '../TitleBar.vue';

function mountTitleBar() {
  const pinia = createPinia();
  setActivePinia(pinia);
  const el = document.createElement('div');
  document.body.appendChild(el);
  const app = createApp({
    render: () =>
      h(TitleBar, {
        isSidebarOpen: true,
        isOutlineOpen: true,
        isSourceMode: false,
        fileTitle: 'a.md',
      }),
  });
  app.use(pinia);
  app.mount(el);
  return { el, app };
}

describe('TitleBar 拖拽区与标准窗口行为', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    emitMenuEventMock.mockClear();
    emitWindowCloseRequestedMock.mockClear();
    minimizeMock.mockClear();
    toggleMaximizeMock.mockClear();
  });

  it('标题栏根元素是 deep 拖拽区，文件名可拖而交互分支显式阻断', async () => {
    const { el } = mountTitleBar();
    const titlebar = el.querySelector('.titlebar') as HTMLElement;
    expect(titlebar.getAttribute('data-tauri-drag-region')).toBe('deep');

    const fileName = el.querySelector('.flex-1') as HTMLElement;
    expect(fileName.textContent).toContain('a.md');
    expect(fileName.getAttribute('data-tauri-drag-region')).toBeNull();
    expect(fileName.closest('[data-tauri-drag-region="false"]')).toBeNull();

    // 菜单容器与右侧控制区必须阻断拖拽，否则 drag.js 会把点击当拖动
    const menuContainer = el.querySelector('[data-menu="file"]')?.parentElement as HTMLElement;
    expect(menuContainer.getAttribute('data-tauri-drag-region')).toBe('false');
    const rightControls = el.querySelector('[aria-label="最小化"]')?.parentElement as HTMLElement;
    expect(rightControls.getAttribute('data-tauri-drag-region')).toBe('false');
  });

  it('菜单下拉层不触发拖拽，且菜单项点击正常派发', async () => {
    const { el } = mountTitleBar();
    const menu = el.querySelector('[data-menu="format"]') as HTMLElement;
    menu.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await nextTick();

    const dropdown = el.querySelector('[data-menu="format"] > div') as HTMLElement;
    expect(dropdown.getAttribute('data-tauri-drag-region')).toBe('false');

    const item = el.querySelector('[data-menu-item="editor.bold"]') as HTMLElement;
    item.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(emitMenuEventMock).toHaveBeenCalledWith('editor.bold');
  });

  it('窗口控制按钮为可交互元素，点击分别执行最小化 / 最大化 / 关闭', () => {
    const { el } = mountTitleBar();
    (el.querySelector('[aria-label="最小化"]') as HTMLElement).click();
    (el.querySelector('[aria-label="最大化或还原"]') as HTMLElement).click();
    (el.querySelector('[aria-label="关闭"]') as HTMLElement).click();

    expect(minimizeMock).toHaveBeenCalledOnce();
    expect(toggleMaximizeMock).toHaveBeenCalledOnce();
    expect(emitWindowCloseRequestedMock).toHaveBeenCalledOnce();
  });
});
