import { describe, expect, it } from 'vitest';
import { parseSession, SESSION_VERSION } from '../session';

describe('parseSession', () => {
  it('接受合法会话并保留顺序与活动项', () => {
    const payload = parseSession({
      version: 1,
      activeTabId: 'tab-2',
      truncated: false,
      tabs: [
        { id: 'tab-1', path: '/a.md', cursor: { line: 3, col: 2 }, scrollTop: 120 },
        { id: 'tab-2', path: null, cursor: { line: 1, col: 1 }, snapshot: { content: '# hi' } },
      ],
    });

    expect(payload).not.toBeNull();
    expect(payload?.version).toBe(SESSION_VERSION);
    expect(payload?.activeTabId).toBe('tab-2');
    expect(payload?.tabs.map((tab) => tab.id)).toEqual(['tab-1', 'tab-2']);
    expect(payload?.tabs[0].cursor).toEqual({ line: 3, col: 2 });
    expect(payload?.tabs[1].snapshot?.content).toBe('# hi');
  });

  it('拒绝非对象、错误版本与缺失 tabs 的内容', () => {
    expect(parseSession(null)).toBeNull();
    expect(parseSession('nope')).toBeNull();
    expect(parseSession([])).toBeNull();
    expect(parseSession({ version: 2, tabs: [] })).toBeNull();
    expect(parseSession({ version: 1 })).toBeNull();
    expect(parseSession({ version: 1, tabs: 'oops' })).toBeNull();
  });

  it('丢弃无效条目与重复 id / 重复路径', () => {
    const payload = parseSession({
      version: 1,
      activeTabId: 'tab-1',
      tabs: [
        { id: 'tab-1', path: '/a.md' },
        { id: 'tab-1', path: '/b.md' },
        { id: 'tab-2', path: '/a.md' },
        { path: '/c.md' },
        { id: '', path: '/d.md' },
        null,
        'string',
        { id: 'tab-3', path: '/e.md' },
      ],
    });

    expect(payload?.tabs.map((tab) => tab.id)).toEqual(['tab-1', 'tab-3']);
  });

  it('丢弃既无路径也无内容快照的空条目', () => {
    const payload = parseSession({
      version: 1,
      activeTabId: 'tab-1',
      tabs: [
        { id: 'tab-1', path: null },
        { id: 'tab-2', path: null, snapshot: { content: 'x' } },
      ],
    });

    expect(payload?.tabs.map((tab) => tab.id)).toEqual(['tab-2']);
  });

  it('activeTabId 不在列表内时回退到第一个标签', () => {
    const payload = parseSession({
      version: 1,
      activeTabId: 'missing',
      tabs: [{ id: 'tab-9', path: '/a.md' }],
    });

    expect(payload?.activeTabId).toBe('tab-9');
  });

  it('对畸形字段做钳制与默认值兜底', () => {
    const payload = parseSession({
      version: 1,
      activeTabId: 'tab-1',
      tabs: [
        {
          id: 'tab-1',
          path: '/a.md',
          cursor: { line: -3, col: 'x' },
          scrollTop: -10,
          view: { viewMode: 'weird', isSourceMode: 'yes' },
          search: { query: 42, useRegex: 'true' },
          snapshot: { content: 123, baseline: null },
        },
      ],
    });

    const tab = payload?.tabs[0];
    expect(tab?.cursor).toEqual({ line: 1, col: 1 });
    expect(tab?.scrollTop).toBe(0);
    expect(tab?.view.viewMode).toBe('editor');
    expect(tab?.view.isSourceMode).toBe(false);
    expect(tab?.search.query).toBe('');
    expect(tab?.search.useRegex).toBe(false);
    expect(tab?.snapshot?.content).toBe('');
    expect(tab?.snapshot?.encoding).toBe('utf-8');
  });

  it('图片标签允许只有视图信息、没有内容快照', () => {
    const payload = parseSession({
      version: 1,
      activeTabId: 'img',
      tabs: [
        { id: 'img', path: '/pics/a.png', view: { viewMode: 'image', imagePath: '/pics/a.png' } },
      ],
    });

    expect(payload?.tabs[0].view.viewMode).toBe('image');
    expect(payload?.tabs[0].view.imagePath).toBe('/pics/a.png');
    // asset URL 是运行时授权的，不落盘
    expect(payload?.tabs[0]).not.toHaveProperty('imagePreviewUrl');
  });

  it('标签数量超上限时截断', () => {
    const tabs = Array.from({ length: 80 }, (_, index) => ({
      id: `tab-${index}`,
      path: `/doc-${index}.md`,
    }));
    const payload = parseSession({ version: 1, activeTabId: 'tab-0', tabs });

    expect(payload?.tabs.length).toBeLessThanOrEqual(60);
  });
});
