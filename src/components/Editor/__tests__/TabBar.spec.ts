// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, reactive, type App } from 'vue';
import TabBar from '../TabBar.vue';
import { createTab, type TabState } from '../../../stores/tabs';

const handlers = {
  activate: vi.fn(),
  close: vi.fn(),
  closeOthers: vi.fn(),
  closeRight: vi.fn(),
  closeLeft: vi.fn(),
  closeSaved: vi.fn(),
  move: vi.fn(),
  newTab: vi.fn(),
};

let app: App | null = null;
let host: HTMLElement | null = null;

/** 按给定标签与活动项挂载 TabBar，返回容器与可变的 props 状态。 */
function mountTabBar(tabs: TabState[], activeId: string) {
  const state = reactive({ tabs, activeId });
  host = document.createElement('div');
  document.body.appendChild(host);
  app = createApp({
    render: () =>
      h(TabBar, {
        tabs: state.tabs,
        activeId: state.activeId,
        onActivate: handlers.activate,
        onClose: handlers.close,
        onCloseOthers: handlers.closeOthers,
        onCloseRight: handlers.closeRight,
        onCloseLeft: handlers.closeLeft,
        onCloseSaved: handlers.closeSaved,
        onMove: handlers.move,
        onNew: handlers.newTab,
      }),
  });
  app.mount(host);
  return { host, state };
}

/** 造一个标签并指定稳定 id。 */
function makeTab(id: string, path: string | null, patch: Partial<TabState> = {}): TabState {
  const tab = createTab({ path });
  tab.id = id;
  Object.assign(tab, patch);
  return tab;
}

/** 派发拖拽事件：happy-dom 不提供 DragEvent / DataTransfer，手工挂一份 stub。 */
function fireDrag(el: Element, type: string) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'dataTransfer', {
    value: { effectAllowed: '', dropEffect: '', setData: vi.fn() },
  });
  el.dispatchEvent(event);
}

function tabEl(container: HTMLElement, id: string): HTMLElement {
  const el = container.querySelector<HTMLElement>(`[data-tab-id="${id}"]`);
  if (!el) throw new Error(`未找到标签 ${id}`);
  return el;
}

describe('TabBar', () => {
  beforeEach(() => {
    Object.values(handlers).forEach((fn) => fn.mockReset());
    // happy-dom 未实现 scrollIntoView，用空实现接住激活项的滚入可视区
    Element.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    app?.unmount();
    host?.remove();
    app = null;
    host = null;
  });

  it('按标签渲染文件名，未命名与图片标签各有显示名', () => {
    const imageTab = makeTab('t3', '/pics/photo.png');
    imageTab.view.viewMode = 'image';
    imageTab.view.imagePath = '/pics/photo.png';

    const { host: el } = mountTabBar(
      [makeTab('t1', '/docs/a.md'), makeTab('t2', null), imageTab],
      't1',
    );

    const labels = [...el.querySelectorAll('.tab-label')].map((item) => item.textContent?.trim());
    expect(labels).toEqual(['a.md', '未命名', 'photo.png']);
    expect(tabEl(el, 't1').getAttribute('aria-selected')).toBe('true');
    expect(tabEl(el, 't1').classList.contains('is-active')).toBe(true);
    expect(tabEl(el, 't2').getAttribute('aria-selected')).toBe('false');
  });

  it('只有脏标签显示未保存圆点', () => {
    const { host: el } = mountTabBar(
      [makeTab('t1', '/docs/a.md', { isDirty: true }), makeTab('t2', '/docs/b.md')],
      't1',
    );

    expect(tabEl(el, 't1').querySelector('.tab-dot')).not.toBeNull();
    expect(tabEl(el, 't2').querySelector('.tab-dot')).toBeNull();
  });

  it('点击标签发出 activate，点关闭按钮只发 close', () => {
    const { host: el } = mountTabBar([makeTab('t1', '/docs/a.md')], 't1');

    tabEl(el, 't1').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(handlers.activate).toHaveBeenCalledWith('t1');

    handlers.activate.mockReset();
    const closeButton = tabEl(el, 't1').querySelector<HTMLElement>('.tab-close');
    closeButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));

    expect(handlers.close).toHaveBeenCalledWith('t1');
    expect(handlers.activate).not.toHaveBeenCalled();
  });

  it('中键按下发出 close', () => {
    const { host: el } = mountTabBar([makeTab('t1', '/docs/a.md')], 't1');

    tabEl(el, 't1').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 1 }));

    expect(handlers.close).toHaveBeenCalledWith('t1');
    expect(handlers.activate).not.toHaveBeenCalled();
  });

  it('拖拽到另一个位置发出 move，落在原位不发', () => {
    const { host: el } = mountTabBar(
      [makeTab('t1', '/docs/a.md'), makeTab('t2', '/docs/b.md'), makeTab('t3', '/docs/c.md')],
      't1',
    );

    fireDrag(tabEl(el, 't1'), 'dragstart');
    fireDrag(tabEl(el, 't2'), 'dragover');
    fireDrag(tabEl(el, 't3'), 'drop');

    expect(handlers.move).toHaveBeenCalledWith(0, 2);

    handlers.move.mockReset();
    fireDrag(tabEl(el, 't2'), 'dragstart');
    fireDrag(tabEl(el, 't2'), 'drop');
    expect(handlers.move).not.toHaveBeenCalled();
  });

  it('没有拖拽中的标签时 drop 不发 move', () => {
    const { host: el } = mountTabBar(
      [makeTab('t1', '/docs/a.md'), makeTab('t2', '/docs/b.md')],
      't1',
    );

    fireDrag(tabEl(el, 't2'), 'drop');

    expect(handlers.move).not.toHaveBeenCalled();
  });

  it('新建按钮发出 new', () => {
    const { host: el } = mountTabBar([makeTab('t1', '/docs/a.md')], 't1');

    el.querySelector<HTMLElement>('.tab-new')?.dispatchEvent(
      new MouseEvent('click', { bubbles: true }),
    );

    expect(handlers.newTab).toHaveBeenCalledTimes(1);
  });

  it('活动项变化后把该标签滚入可视区', async () => {
    const { host: el, state } = mountTabBar(
      [makeTab('t1', '/docs/a.md'), makeTab('t2', '/docs/b.md')],
      't1',
    );
    const scrollIntoView = vi.mocked(Element.prototype.scrollIntoView);
    // 挂载时的 immediate 回调也要 await nextTick 才真正滚动，先把这一轮排空再清计数
    await nextTick();
    await nextTick();
    scrollIntoView.mockClear();

    state.activeId = 't2';
    await nextTick();
    await nextTick();

    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    const [target] = scrollIntoView.mock.contexts;
    expect((target as HTMLElement).getAttribute('data-tab-id')).toBe('t2');
    expect(tabEl(el, 't2').classList.contains('is-active')).toBe(true);
  });

  // ── 右键菜单 ──────────────────────────────────────────────

  /** 在标签上右键并等一帧渲染（菜单 Teleport 到 body，从 document 上取）。 */
  async function openContextMenu(container: HTMLElement, id: string) {
    tabEl(container, id).dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 60 }),
    );
    await nextTick();
    return document.querySelector<HTMLElement>('.tab-menu');
  }

  function menuItems(): HTMLButtonElement[] {
    return [...document.querySelectorAll<HTMLButtonElement>('.tab-menu .tab-menu-item')];
  }

  it('右键标签弹出五项菜单，左右关闭按位置禁用', async () => {
    const { host: el } = mountTabBar(
      [makeTab('t1', '/docs/a.md'), makeTab('t2', '/docs/b.md'), makeTab('t3', '/docs/c.md')],
      't1',
    );

    expect(await openContextMenu(el, 't1')).not.toBeNull();
    expect(menuItems().map((item) => item.textContent?.trim())).toEqual([
      '关闭',
      '关闭其他',
      '关闭右侧',
      '关闭左侧',
      '关闭已保存',
    ]);
    // 第一个标签：右侧可以关，左侧没有东西可关
    expect(menuItems()[2].disabled).toBe(false);
    expect(menuItems()[3].disabled).toBe(true);

    await openContextMenu(el, 't3');
    // 最后一个标签：没有右侧
    expect(menuItems()[2].disabled).toBe(true);
    expect(menuItems()[3].disabled).toBe(false);
  });

  it('单标签时关闭其他与左右两侧都禁用，关闭已保存仍可用', async () => {
    const { host: el } = mountTabBar([makeTab('t1', '/docs/a.md')], 't1');

    await openContextMenu(el, 't1');

    expect(menuItems()[1].disabled).toBe(true);
    expect(menuItems()[2].disabled).toBe(true);
    expect(menuItems()[3].disabled).toBe(true);
    expect(menuItems()[4].disabled).toBe(false);
  });

  it('点击菜单项发出对应事件并收起菜单', async () => {
    const { host: el } = mountTabBar(
      [makeTab('t1', '/docs/a.md'), makeTab('t2', '/docs/b.md'), makeTab('t3', '/docs/c.md')],
      't2',
    );

    await openContextMenu(el, 't2');
    menuItems()[1].dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await nextTick();
    expect(handlers.closeOthers).toHaveBeenCalledWith('t2');
    expect(document.querySelector('.tab-menu')).toBeNull();

    await openContextMenu(el, 't2');
    menuItems()[2].dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await nextTick();
    expect(handlers.closeRight).toHaveBeenCalledWith('t2');

    await openContextMenu(el, 't2');
    menuItems()[3].dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await nextTick();
    expect(handlers.closeLeft).toHaveBeenCalledWith('t2');

    await openContextMenu(el, 't2');
    menuItems()[4].dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await nextTick();
    expect(handlers.closeSaved).toHaveBeenCalledTimes(1);
  });

  it('全是脏标签时关闭已保存禁用，按 Esc 收起菜单', async () => {
    const { host: el } = mountTabBar(
      [
        makeTab('t1', '/docs/a.md', { isDirty: true }),
        makeTab('t2', '/docs/b.md', { isDirty: true }),
      ],
      't1',
    );

    await openContextMenu(el, 't1');
    expect(menuItems()[4].disabled).toBe(true);

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await nextTick();

    expect(document.querySelector('.tab-menu')).toBeNull();
  });
});
