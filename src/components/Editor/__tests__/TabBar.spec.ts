// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, reactive, type App } from 'vue';
import TabBar from '../TabBar.vue';
import { createTab, type TabState } from '../../../stores/tabs';

const handlers = {
  activate: vi.fn(),
  close: vi.fn(),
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
});
