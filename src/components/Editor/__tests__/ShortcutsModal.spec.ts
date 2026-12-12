// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import { createPinia } from 'pinia';
import ShortcutsModal from '../ShortcutsModal.vue';
import { isMac } from '../../../utils/platform';

let app: App | null = null;
let host: HTMLElement | null = null;

beforeEach(() => {
  document.body.innerHTML = '';
});

afterEach(() => {
  app?.unmount();
  app = null;
  host?.remove();
  host = null;
});

async function mountModal() {
  host = document.createElement('div');
  document.body.appendChild(host);
  app = createApp({
    render: () => h(ShortcutsModal, { visible: true, onClose: () => {} }),
  });
  app.use(createPinia());
  app.mount(host);
  await nextTick();
  return document.body;
}

describe('ShortcutsModal', () => {
  it('shows registry groups plus the built-in / system / panel groups', async () => {
    const body = await mountModal();
    const titles = Array.from(body.querySelectorAll('.shortcut-group-title')).map((el) =>
      el.textContent?.trim(),
    );
    expect(titles).toContain('文件');
    expect(titles).toContain('格式化');
    expect(titles).toContain('编辑器内置');
    expect(titles).toContain('系统菜单');
    expect(titles).toContain('面板通用按键');
    expect(body.textContent).toContain('插入分隔线');
  });

  it('renders the minus-key shortcut without losing the key', async () => {
    const body = await mountModal();
    const keys = Array.from(body.querySelectorAll('.shortcut-key')).map((el) =>
      el.textContent?.trim(),
    );
    expect(keys).toContain(isMac ? '⌘⇧-' : 'Ctrl+Shift+-');
  });

  it('omits commands without a shortcut (PDF export)', async () => {
    const body = await mountModal();
    expect(body.textContent).not.toContain('导出当前文档为 PDF 文件');
  });
});
