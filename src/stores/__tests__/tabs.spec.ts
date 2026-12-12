import { beforeEach, describe, expect, it } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { MAX_OPEN_TABS, MAX_TAB_SNAPSHOT_BYTES, useTabsStore } from '../tabs';
import { useFileStore } from '../file';

function setup() {
  setActivePinia(createPinia());
  return { tabs: useTabsStore(), file: useFileStore() };
}

describe('tabs store：基础不变量', () => {
  beforeEach(() => setActivePinia(createPinia()));

  it('初始状态有且仅有一个空白未命名标签', () => {
    const tabs = useTabsStore();
    expect(tabs.tabs).toHaveLength(1);
    expect(tabs.activeTabId).toBe(tabs.tabs[0].id);
    expect(tabs.activeTab.path).toBeNull();
    expect(tabs.activeTab.content).toBe('');
    expect(tabs.activeTab.isDirty).toBe(false);
    expect(tabs.activeIndex).toBe(0);
  });

  it('同一路径只创建一个标签，重复打开只激活', () => {
    const tabs = useTabsStore();
    const first = tabs.ensurePathTab('/docs/a.md');
    expect(first.created).toBe(true);

    const second = tabs.ensurePathTab('/docs/a.md');
    expect(second.created).toBe(false);
    expect(second.id).toBe(first.id);
    expect(tabs.tabs).toHaveLength(2); // 初始空白 + a.md
    expect(tabs.activeTabId).toBe(first.id);
  });

  it('不同路径开新标签并激活最新', () => {
    const tabs = useTabsStore();
    const a = tabs.ensurePathTab('/docs/a.md').id;
    const b = tabs.ensurePathTab('/docs/b.md').id;
    expect(tabs.tabs).toHaveLength(3);
    expect(tabs.activeTabId).toBe(b);
    expect(tabs.tabs.map((tab) => tab.id)).toEqual([tabs.tabs[0].id, a, b]);
  });

  it('新建未命名标签记录建议目录', () => {
    const tabs = useTabsStore();
    const id = tabs.createUntitled('/work');
    expect(tabs.activeTabId).toBe(id);
    expect(tabs.activeTab.path).toBeNull();
    expect(tabs.activeTab.suggestedDir).toBe('/work');
  });

  it('move 调整顺序且不丢标签', () => {
    const tabs = useTabsStore();
    tabs.createUntitled(null);
    tabs.createUntitled(null);
    const ids = tabs.tabs.map((tab) => tab.id);

    tabs.move(2, 0);
    expect(tabs.tabs.map((tab) => tab.id)).toEqual([ids[2], ids[0], ids[1]]);

    tabs.move(0, 99);
    expect(tabs.tabs.map((tab) => tab.id)).toEqual([ids[0], ids[1], ids[2]]);
  });

  it('超过上限时拒绝新建标签', () => {
    const tabs = useTabsStore();
    while (tabs.tabs.length < MAX_OPEN_TABS) {
      expect(tabs.createUntitled(null)).not.toBe('');
    }
    expect(tabs.tabCount).toBe(MAX_OPEN_TABS);
    expect(tabs.canOpenMore).toBe(false);
    expect(tabs.createUntitled(null)).toBe('');
    expect(tabs.ensurePathTab('/docs/overflow.md')).toEqual({ id: '', created: false });
    expect(tabs.tabCount).toBe(MAX_OPEN_TABS);
  });
});

describe('tabs store：关闭与激活', () => {
  beforeEach(() => setActivePinia(createPinia()));

  it('关闭活动标签后优先激活右邻', () => {
    const tabs = useTabsStore();
    const a = tabs.ensurePathTab('/a.md').id;
    const b = tabs.ensurePathTab('/b.md').id;
    const c = tabs.ensurePathTab('/c.md').id;

    tabs.activate(b);
    tabs.removeTab(b);
    expect(tabs.activeTabId).toBe(c);
    expect(tabs.tabs.map((tab) => tab.id)).not.toContain(b);
    expect(tabs.tabs.map((tab) => tab.id)).toEqual([tabs.tabs[0].id, a, c]);
  });

  it('关闭最右侧活动标签后回退左邻', () => {
    const tabs = useTabsStore();
    const a = tabs.ensurePathTab('/a.md').id;
    const b = tabs.ensurePathTab('/b.md').id;
    tabs.activate(b);
    tabs.removeTab(b);
    expect(tabs.activeTabId).toBe(a);
  });

  it('关闭非活动标签不改变活动项', () => {
    const tabs = useTabsStore();
    const a = tabs.ensurePathTab('/a.md').id;
    const b = tabs.ensurePathTab('/b.md').id;
    tabs.activate(b);
    tabs.removeTab(a);
    expect(tabs.activeTabId).toBe(b);
  });

  it('关闭最后一个标签自动补一个空白未命名标签', () => {
    const tabs = useTabsStore();
    const only = tabs.activeTabId;
    tabs.removeTab(only);
    expect(tabs.tabs).toHaveLength(1);
    expect(tabs.activeTabId).toBe(tabs.tabs[0].id);
    expect(tabs.tabs[0].path).toBeNull();
    expect(tabs.tabs[0].isDirty).toBe(false);
  });

  it('closeAll 保留一个空白标签（关闭文件夹语义）', () => {
    const tabs = useTabsStore();
    tabs.ensurePathTab('/a.md');
    tabs.createUntitled('/x');
    tabs.closeAll();
    expect(tabs.tabs).toHaveLength(1);
    expect(tabs.activeTab.path).toBeNull();
    expect(tabs.activeTab.content).toBe('');
    expect(tabs.activeTabId).toBe(tabs.tabs[0].id);
  });

  it('next / previous 循环切换', () => {
    const tabs = useTabsStore();
    const a = tabs.ensurePathTab('/a.md').id;
    const b = tabs.ensurePathTab('/b.md').id;
    const c = tabs.ensurePathTab('/c.md').id; // 初始空白、a、b、c

    tabs.activate(c);
    expect(tabs.activateNext()).toBe(tabs.tabs[0].id);
    expect(tabs.activatePrevious()).toBe(c);
    expect(tabs.tabs.map((tab) => tab.id)).toEqual([tabs.tabs[0].id, a, b, c]);
  });

  it('jump 按 1 基下标激活，越界返回 null', () => {
    const tabs = useTabsStore();
    const a = tabs.ensurePathTab('/a.md').id;
    expect(tabs.activateByIndex(2)).toBe(a);
    expect(tabs.activateByIndex(99)).toBeNull();
    expect(tabs.activateByIndex(0)).toBeNull();
  });
});

describe('tabs store：脏状态与内容基准', () => {
  beforeEach(() => setActivePinia(createPinia()));

  it('内容偏离基准且用户编辑过才算脏', () => {
    const tabs = useTabsStore();
    const id = tabs.activeTabId;

    tabs.markUserEdit(id);
    expect(tabs.activeTab.hasUserEdit).toBe(true);
    expect(tabs.activeTab.isDirty).toBe(false); // 内容未变，不算脏

    tabs.updateContent(id, 'hello');
    expect(tabs.activeTab.isDirty).toBe(true);

    tabs.updateContent(id, '');
    expect(tabs.activeTab.isDirty).toBe(false); // 撤回到基准自动去脏
  });

  it('markSaved 重置基准与编辑标记', () => {
    const tabs = useTabsStore();
    const id = tabs.activeTabId;
    tabs.updateContent(id, 'hello');
    tabs.markUserEdit(id);

    tabs.markSaved(id, 1700000000000);
    expect(tabs.activeTab.isDirty).toBe(false);
    expect(tabs.activeTab.hasUserEdit).toBe(false);
    expect(tabs.activeTab.baseline).toBe('hello');
    expect(tabs.activeTab.lastModifiedTime).toBe(1700000000000);
  });

  it('尾部空行差异不触发脏状态', () => {
    const tabs = useTabsStore();
    const id = tabs.activeTabId;
    tabs.replaceDocument(id, { content: '# A\n', path: '/a.md' });
    tabs.markUserEdit(id);
    tabs.updateContent(id, '# A\n\n\n');
    expect(tabs.activeTab.isDirty).toBe(false);
    tabs.updateContent(id, '# B');
    expect(tabs.activeTab.isDirty).toBe(true);
  });

  it('CRLF 与 LF 视为同一内容', () => {
    const tabs = useTabsStore();
    const id = tabs.activeTabId;
    tabs.replaceDocument(id, { content: 'line1\nline2', path: '/a.md' });
    tabs.markUserEdit(id);
    tabs.updateContent(id, 'line1\r\nline2');
    expect(tabs.activeTab.isDirty).toBe(false);
  });

  it('dirtyTabs 只含真正脏的标签', () => {
    const tabs = useTabsStore();
    const a = tabs.ensurePathTab('/a.md').id;
    const b = tabs.ensurePathTab('/b.md').id;
    tabs.replaceDocument(a, { content: 'a', path: '/a.md' });
    tabs.replaceDocument(b, { content: 'b', path: '/b.md' });

    tabs.activate(a);
    tabs.updateContent(a, 'a2');
    tabs.markUserEdit(a);
    tabs.updateContent(b, 'b2');

    expect(tabs.dirtyTabs.map((tab) => tab.id)).toEqual([a]);
  });
});

describe('file store 投影层', () => {
  beforeEach(() => setActivePinia(createPinia()));

  it('setContent / markUserEdit 作用在活动标签', () => {
    const { tabs, file } = setup();
    const a = tabs.ensurePathTab('/a.md').id;

    file.setContent('# A');
    file.markUserEdit();
    expect(tabs.resolveTab(a).content).toBe('# A');
    expect(tabs.resolveTab(a).isDirty).toBe(true);
  });

  it('切换标签后 currentFile 指向新活动标签，旧标签内容不受影响', () => {
    const { tabs, file } = setup();
    const a = tabs.ensurePathTab('/a.md').id;
    file.setContent('# A');
    file.markUserEdit();

    const b = tabs.ensurePathTab('/b.md').id;
    file.setContent('# B');

    expect(tabs.resolveTab(b).content).toBe('# B');
    expect(tabs.resolveTab(a).content).toBe('# A');
    expect(file.currentFile.content).toBe('# B');

    tabs.activate(a);
    expect(file.currentFile.content).toBe('# A');
    expect(file.hasUserEdit).toBe(true);
  });

  it('setFile 重置整份文档并清脏', () => {
    const { tabs, file } = setup();
    const id = tabs.activeTabId;
    file.setContent('temp');
    file.markUserEdit();
    expect(file.currentFile.isDirty).toBe(true);

    file.setFile('# Loaded', '/a.md', 123, 'markdown', 'utf-8', true);
    expect(tabs.resolveTab(id).path).toBe('/a.md');
    expect(tabs.resolveTab(id).content).toBe('# Loaded');
    expect(tabs.resolveTab(id).baseline).toBe('# Loaded');
    expect(file.currentFile.isDirty).toBe(false);
  });

  it('reset 只清空活动标签', () => {
    const { tabs, file } = setup();
    const a = tabs.ensurePathTab('/a.md').id;
    file.setContent('A');
    file.markUserEdit();
    const b = tabs.ensurePathTab('/b.md').id;

    file.reset();
    expect(tabs.resolveTab(b).path).toBeNull();
    expect(tabs.resolveTab(b).content).toBe('');
    expect(tabs.resolveTab(b).isDirty).toBe(false);
    expect(tabs.resolveTab(a).content).toBe('A');
  });

  it('currentFile 保留字段直接赋值的兼容性', () => {
    const { tabs, file } = setup();
    const id = tabs.activeTabId;
    file.currentFile.path = '/direct/assign.md';
    file.currentFile.encoding = 'gb18030';
    expect(tabs.resolveTab(id).path).toBe('/direct/assign.md');
    expect(tabs.resolveTab(id).encoding).toBe('gb18030');
  });

  it('suggestedDir 按标签独立', () => {
    const { tabs, file } = setup();
    const a = tabs.activeTabId;
    file.setSuggestedDir('/one');

    const b = tabs.createUntitled('/two');
    expect(file.suggestedDir).toBe('/two');
    tabs.activate(a);
    expect(file.suggestedDir).toBe('/one');
    expect(tabs.resolveTab(b).suggestedDir).toBe('/two');
  });
});

describe('tabs store：大纲 / 视图 / 光标按标签隔离', () => {
  beforeEach(() => setActivePinia(createPinia()));

  it('大纲与字数互不串标签', () => {
    const tabs = useTabsStore();
    const a = tabs.ensurePathTab('/a.md').id;
    const b = tabs.ensurePathTab('/b.md').id;

    tabs.updateOutline(a, {
      outline: [{ text: 'A', level: 1, pos: 0 }],
      wordCount: 10,
      activeOutlinePos: 0,
    });
    tabs.updateOutline(b, {
      outline: [{ text: 'B', level: 2, pos: 5 }],
      wordCount: 20,
    });

    expect(tabs.resolveTab(a).outline[0].text).toBe('A');
    expect(tabs.resolveTab(a).wordCount).toBe(10);
    expect(tabs.resolveTab(b).outline[0].text).toBe('B');
    expect(tabs.resolveTab(b).wordCount).toBe(20);
  });

  it('大纲更新后失效的 activeOutlinePos 被清空', () => {
    const tabs = useTabsStore();
    const id = tabs.activeTabId;
    tabs.updateOutline(id, {
      outline: [{ text: 'A', level: 1, pos: 10 }],
      activeOutlinePos: 10,
    });
    tabs.updateOutline(id, { outline: [{ text: 'B', level: 1, pos: 99 }] });
    expect(tabs.activeTab.activeOutlinePos).toBeNull();
  });

  it('光标、滚动、视图状态写入活动标签', () => {
    const tabs = useTabsStore();
    const id = tabs.activeTabId;
    tabs.updateCursor(id, { line: 5, col: 3 });
    tabs.updateScroll(id, 120);
    tabs.setView(id, { isSourceMode: true });

    expect(tabs.activeTab.cursor).toEqual({ line: 5, col: 3 });
    expect(tabs.activeTab.scrollTop).toBe(120);
    expect(tabs.activeTab.view.isSourceMode).toBe(true);
  });

  it('markActivated 标记懒挂载', () => {
    const tabs = useTabsStore();
    expect(tabs.activeTab.everActivated).toBe(false);
    tabs.markActivated(tabs.activeTabId);
    expect(tabs.activeTab.everActivated).toBe(true);
  });
});

describe('tabs store：路径变更', () => {
  beforeEach(() => setActivePinia(createPinia()));

  it('resolvePath 只改 path 不改 id', () => {
    const tabs = useTabsStore();
    const id = tabs.ensurePathTab('/a.md').id;
    tabs.resolvePath(id, '/renamed.md');
    expect(tabs.resolveTab(id).path).toBe('/renamed.md');
    expect(tabs.tabCount).toBe(2);
  });

  it('resolvePath 合并到已存在的同路径标签', () => {
    const tabs = useTabsStore();
    const a = tabs.ensurePathTab('/a.md').id;
    const b = tabs.ensurePathTab('/b.md').id;

    tabs.resolvePath(b, '/a.md');
    expect(tabs.tabCount).toBe(2); // 初始空白 + a.md
    expect(tabs.tabs.some((tab) => tab.id === b)).toBe(false);
    expect(tabs.activeTabId).toBe(a);
  });

  it('dropPath 保留缓冲区并标记文件已删除', () => {
    const tabs = useTabsStore();
    const id = tabs.ensurePathTab('/a.md').id;
    tabs.replaceDocument(id, { content: 'keep me', path: '/a.md' });

    const hits = tabs.dropPath('/a.md');
    expect(hits).toEqual([id]);
    expect(tabs.resolveTab(id).fileDeleted).toBe(true);
    expect(tabs.resolveTab(id).content).toBe('keep me');
    expect(tabs.dropPath('/nope.md')).toEqual([]);
  });

  it('markEncodingResolved 按标签记录编码', () => {
    const tabs = useTabsStore();
    const id = tabs.activeTabId;
    tabs.markEncodingResolved(id, 'gb18030');
    expect(tabs.activeTab.encoding).toBe('gb18030');
    expect(tabs.activeTab.encodingResolved).toBe(true);
  });
});

describe('tabs store：会话快照', () => {
  beforeEach(() => setActivePinia(createPinia()));

  it('只对未命名或脏标签写内容快照', () => {
    const tabs = useTabsStore();
    const clean = tabs.ensurePathTab('/clean.md').id;
    tabs.replaceDocument(clean, { content: '# clean', path: '/clean.md' });

    const dirty = tabs.ensurePathTab('/dirty.md').id;
    tabs.replaceDocument(dirty, { content: '# dirty', path: '/dirty.md' });
    tabs.updateContent(dirty, '# dirty edited');
    tabs.markUserEdit(dirty);

    const untitled = tabs.createUntitled('/work');
    tabs.updateContent(untitled, 'draft');

    const payload = tabs.snapshot();
    const byId = new Map(payload.tabs.map((entry) => [entry.id, entry]));

    expect(byId.get(clean)?.snapshot).toBeUndefined();
    expect(byId.get(dirty)?.snapshot?.content).toBe('# dirty edited');
    expect(byId.get(dirty)?.hasUserEdit).toBe(true);
    expect(byId.get(untitled)?.snapshot?.content).toBe('draft');
    expect(payload.truncated).toBe(false);
  });

  it('快照往返保留顺序、活动项、光标、滚动与未保存内容', () => {
    const tabs = useTabsStore();
    const a = tabs.ensurePathTab('/a.md').id;
    const b = tabs.ensurePathTab('/b.md').id;
    tabs.replaceDocument(a, { content: 'A', path: '/a.md' });
    tabs.replaceDocument(b, { content: 'B', path: '/b.md' });

    tabs.activate(b);
    tabs.updateCursor(b, { line: 4, col: 2 });
    tabs.updateScroll(b, 240);
    tabs.updateContent(b, 'B edited');
    tabs.markUserEdit(b);
    tabs.setView(b, { isSourceMode: true });

    const payload = tabs.snapshot();

    // 模拟重启：新 pinia 实例
    setActivePinia(createPinia());
    const revived = useTabsStore();
    revived.restore(payload);

    expect(revived.tabs.map((tab) => tab.path)).toEqual([null, '/a.md', '/b.md']);
    expect(revived.activeTabId).toBe(b);
    expect(revived.activeTab.cursor).toEqual({ line: 4, col: 2 });
    expect(revived.activeTab.scrollTop).toBe(240);
    expect(revived.activeTab.view.isSourceMode).toBe(true);
    expect(revived.activeTab.content).toBe('B edited');
    expect(revived.activeTab.isDirty).toBe(true);
    expect(revived.activeTab.everActivated).toBe(false);
    expect(revived.resolveTab(a).content).toBe('');
  });

  it('非法或空 payload 回退到单个空白标签', () => {
    const tabs = useTabsStore();
    tabs.ensurePathTab('/a.md');

    tabs.restore(null);
    expect(tabs.tabCount).toBe(1);
    expect(tabs.activeTab.path).toBeNull();

    tabs.restore({ version: 1, activeTabId: 'x', tabs: [], truncated: false });
    expect(tabs.tabCount).toBe(1);
    expect(tabs.activeTabId).toBe(tabs.tabs[0].id);
  });

  it('恢复时对重复 id / 重复 path 去重', () => {
    const tabs = useTabsStore();
    tabs.restore({
      version: 1,
      activeTabId: 'missing',
      truncated: false,
      tabs: [
        { id: 't1', path: '/a.md', cursor: { line: 1, col: 1 }, scrollTop: 0, hasUserEdit: false, view: { isSourceMode: false, viewMode: 'editor', imagePath: null }, search: { query: '', replace: '', useRegex: false, caseSensitive: false } },
        { id: 't1', path: '/b.md', cursor: { line: 1, col: 1 }, scrollTop: 0, hasUserEdit: false, view: { isSourceMode: false, viewMode: 'editor', imagePath: null }, search: { query: '', replace: '', useRegex: false, caseSensitive: false } },
        { id: 't2', path: '/a.md', cursor: { line: 1, col: 1 }, scrollTop: 0, hasUserEdit: false, view: { isSourceMode: false, viewMode: 'editor', imagePath: null }, search: { query: '', replace: '', useRegex: false, caseSensitive: false } },
      ],
    });

    expect(tabs.tabs).toHaveLength(1);
    expect(tabs.tabs[0].path).toBe('/a.md');
    expect(tabs.activeTabId).toBe('t1'); // activeTabId 失效时回退首个
  });

  it('超出单标签快照上限时裁掉内容并标记 truncated', () => {
    const tabs = useTabsStore();
    const id = tabs.activeTabId;
    const huge = 'x'.repeat(MAX_TAB_SNAPSHOT_BYTES + 10);
    tabs.updateContent(id, huge);
    tabs.markUserEdit(id);

    const payload = tabs.snapshot();
    expect(payload.truncated).toBe(true);
    expect(payload.tabs[0].snapshot).toBeUndefined();
    expect(payload.tabs[0].path).toBeNull();
  });

  it('图片标签快照只记路径不记内容', () => {
    const tabs = useTabsStore();
    const id = tabs.createImageTab('/pics/a.png', 'asset://a.png');
    expect(tabs.activeTab.view.viewMode).toBe('image');
    expect(tabs.activeTab.isDirty).toBe(false);

    const entry = tabs.snapshot().tabs.find((item) => item.id === id);
    expect(entry?.view.imagePath).toBe('/pics/a.png');
    // 图片标签没有内容可丢，不需要内容快照
    expect(entry?.snapshot).toBeUndefined();
  });

  it('空白未命名标签可被复用，写过内容的不复用', () => {
    const tabs = useTabsStore();
    // 初始就是空白未命名标签
    expect(tabs.findReusableBlankTab()).toBe(tabs.activeTabId);

    // 用户输入过内容后不再复用
    tabs.updateContent(tabs.activeTabId, 'draft');
    tabs.markUserEdit();
    expect(tabs.findReusableBlankTab()).toBeNull();

    // 已落盘的标签更不复用
    const parsed = useTabsStore();
    parsed.replaceDocument(parsed.activeTabId, { content: 'x', path: '/docs/a.md' });
    expect(parsed.findReusableBlankTab()).toBeNull();
  });
});

describe('tabs store：编辑器内容同步与脏标记', () => {
  beforeEach(() => setActivePinia(createPinia()));

  /** 模拟「退出时选了不保存 → 下次启动从会话快照恢复」的脏标签。 */
  function restoreDirtyTab() {
    const tabs = useTabsStore();
    tabs.restore({
      version: 1,
      activeTabId: 't1',
      truncated: false,
      tabs: [
        {
          id: 't1',
          path: '/docs/a.md',
          cursor: { line: 1, col: 1 },
          scrollTop: 0,
          hasUserEdit: true,
          view: { isSourceMode: false, viewMode: 'editor', imagePath: null },
          search: { query: '', replace: '', useRegex: false, caseSensitive: false },
          snapshot: {
            content: '# 改过的内容',
            baseline: '# 原文',
            lastModifiedTime: null,
            encoding: 'utf-8',
            encodingResolved: true,
            language: null,
          },
        },
      ],
    });
    return tabs;
  }

  it('会话快照恢复出的未保存修改带脏标记', () => {
    const tabs = restoreDirtyTab();
    expect(tabs.tabs[0].hasUserEdit).toBe(true);
    expect(tabs.tabs[0].isDirty).toBe(true);
  });

  it('脏标签挂载时同步编辑器序列化结果，仍保留脏标记与原基准', () => {
    const tabs = restoreDirtyTab();
    const baselineBefore = tabs.tabs[0].baseline;

    // 编辑器挂载时把序列化结果写回（与快照内容通常只差尾部换行）
    tabs.syncEditorContent('t1', '# 改过的内容\n');

    expect(tabs.tabs[0].content).toBe('# 改过的内容\n');
    expect(tabs.tabs[0].baseline).toBe(baselineBefore);
    expect(tabs.tabs[0].isDirty).toBe(true);
  });

  it('干净标签同步内容时把基准一起对齐，不产生假脏', () => {
    const tabs = useTabsStore();
    const id = tabs.ensurePathTab('/docs/b.md').id;
    tabs.replaceDocument(id, { content: '# 原文', path: '/docs/b.md' });

    tabs.syncEditorContent(id, '# 原文\n');

    const tab = tabs.tabs.find((item) => item.id === id);
    expect(tab?.baseline).toBe('# 原文\n');
    expect(tab?.isDirty).toBe(false);
  });
});

describe('tabs store：历史版本覆盖恢复', () => {
  beforeEach(() => setActivePinia(createPinia()));

  it('requestHistoryReset 只自增令牌，不动内容与脏状态', () => {
    const tabs = useTabsStore();
    const id = tabs.ensurePathTab('/docs/c.md').id;
    tabs.replaceDocument(id, { content: '# 原文', path: '/docs/c.md' });
    tabs.markUserEdit(id);
    tabs.updateContent(id, '# 改过');

    tabs.requestHistoryReset(id);

    const tab = tabs.tabs.find((item) => item.id === id);
    expect(tab?.historyResetToken).toBe(1);
    expect(tab?.content).toBe('# 改过');
    expect(tab?.isDirty).toBe(true);
  });

  it('replaceDocument 不连带清撤销栈（外改同步仍复用同一个动作）', () => {
    const tabs = useTabsStore();
    const id = tabs.ensurePathTab('/docs/d.md').id;
    tabs.requestHistoryReset(id);
    const before = tabs.tabs.find((item) => item.id === id)?.historyResetToken;

    tabs.replaceDocument(id, { content: '# 外部内容', path: '/docs/d.md' });

    expect(tabs.tabs.find((item) => item.id === id)?.historyResetToken).toBe(before);
  });
});
