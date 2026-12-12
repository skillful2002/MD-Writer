// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  buildWikilinkTarget,
  handleEditorTreeEntryDrop,
  isSamePath,
  resolveTreeEntryDropEffect,
} from '../editor-tree-entry-drop';
import { clearTreeEntryDragData, peekTreeEntry, setTreeEntryDragData } from '../tree-entry-drag';

interface InsertedNode {
  pos: number | 'selection';
  attrs: Record<string, string>;
}

function createFakeView() {
  const inserted: InsertedNode[] = [];

  const chainable = (pos: number | 'selection', attrs: Record<string, string>) => ({
    scrollIntoView() {
      inserted.push({ pos, attrs });
      return this;
    },
  });

  const view = {
    state: {
      selection: { from: 3 },
      schema: {
        nodes: {
          wikilink: {
            create: (attrs: Record<string, string>) => ({ attrs }),
          },
        },
      },
      doc: {
        resolve: () => ({ parent: { isTextblock: true, type: { spec: {} } } }),
      },
      get tr() {
        return {
          insert: (pos: number, node: { attrs: Record<string, string> }) =>
            chainable(pos, node.attrs),
          replaceSelectionWith: (node: { attrs: Record<string, string> }) =>
            chainable('selection', node.attrs),
        };
      },
    },
    posAtCoords: () => null,
    dispatch: () => {},
  };

  return { view: view as never, inserted };
}

interface FakeDropEvent extends Event {
  prevented: boolean;
}

/** 只带 preventDefault 的最小拖拽事件；定位走 posAtCoords=null 的选区兜底。 */
function fakeDropEvent(): FakeDropEvent {
  const event = {
    clientX: 0,
    clientY: 0,
    dataTransfer: null,
    prevented: false,
    preventDefault() {
      event.prevented = true;
    },
  };
  return event as unknown as FakeDropEvent;
}

function startDrag(path: string, kind: Parameters<typeof setTreeEntryDragData>[1]['kind']) {
  setTreeEntryDragData({ dataTransfer: null } as unknown as DragEvent, { path, kind });
}

beforeEach(() => {
  clearTreeEntryDragData();
});

afterEach(() => {
  clearTreeEntryDragData();
});

describe('handleEditorTreeEntryDrop', () => {
  it('inserts a relative-path wikilink for a markdown file', () => {
    startDrag('/ws/blog/notes/a.md', 'markdown');
    const { view, inserted } = createFakeView();
    const event = fakeDropEvent();

    expect(handleEditorTreeEntryDrop(view, event as unknown as DragEvent, '/ws/blog/post.md')).toBe(
      true,
    );
    expect(event.prevented).toBe(true);
    expect(inserted).toEqual([{ pos: 3, attrs: { target: './notes/a.md', alias: 'a' } }]);
  });

  it('prefixes ./ for a file in the same directory', () => {
    startDrag('/ws/blog/a.md', 'markdown');
    const { view, inserted } = createFakeView();

    handleEditorTreeEntryDrop(view, fakeDropEvent() as unknown as DragEvent, '/ws/blog/post.md');
    expect(inserted[0].attrs.target).toBe('./a.md');
  });

  it('walks up for a file in a sibling directory', () => {
    startDrag('/ws/blog/a.md', 'markdown');
    const { view, inserted } = createFakeView();

    handleEditorTreeEntryDrop(view, fakeDropEvent() as unknown as DragEvent, '/ws/blog/notes/b.md');
    expect(inserted[0].attrs.target).toBe('../a.md');
  });

  it('leaves images to the existing insert-image path', () => {
    startDrag('/ws/blog/p.png', 'image');
    const { view, inserted } = createFakeView();
    const event = fakeDropEvent();

    expect(handleEditorTreeEntryDrop(view, event as unknown as DragEvent, '/ws/blog/post.md')).toBe(
      false,
    );
    expect(event.prevented).toBe(false);
    expect(inserted).toHaveLength(0);
    // 不消费 pending，交给插图分支后由 dragend 清理
    expect(peekTreeEntry()).not.toBeNull();
  });

  it('ignores directories', () => {
    startDrag('/ws/blog/notes', 'directory');
    const { view, inserted } = createFakeView();
    const event = fakeDropEvent();

    expect(handleEditorTreeEntryDrop(view, event as unknown as DragEvent, '/ws/blog/post.md')).toBe(
      true,
    );
    expect(event.prevented).toBe(true);
    expect(inserted).toHaveLength(0);
  });

  it('refuses to link a document to itself', () => {
    startDrag('/ws/blog/post.md', 'markdown');
    const { view, inserted } = createFakeView();
    const event = fakeDropEvent();

    expect(handleEditorTreeEntryDrop(view, event as unknown as DragEvent, '/ws/blog/post.md')).toBe(
      true,
    );
    expect(event.prevented).toBe(true);
    expect(inserted).toHaveLength(0);
  });

  it('ignores drops that are not tree drags', () => {
    const { view, inserted } = createFakeView();
    expect(
      handleEditorTreeEntryDrop(
        view,
        fakeDropEvent() as unknown as DragEvent,
        '/ws/blog/post.md',
      ),
    ).toBe(false);
    expect(inserted).toHaveLength(0);
  });
});

describe('resolveTreeEntryDropEffect', () => {
  it('returns null for foreign drags', () => {
    expect(resolveTreeEntryDropEffect(fakeDropEvent() as unknown as DragEvent, '/ws/a.md')).toBeNull();
  });

  it('allows copying images and other files', () => {
    startDrag('/ws/a.png', 'image');
    expect(resolveTreeEntryDropEffect(fakeDropEvent() as unknown as DragEvent, '/ws/a.md')).toBe(
      'copy',
    );

    startDrag('/ws/b.md', 'markdown');
    expect(resolveTreeEntryDropEffect(fakeDropEvent() as unknown as DragEvent, '/ws/a.md')).toBe(
      'copy',
    );
  });

  it('forbids directories and self drops', () => {
    startDrag('/ws/notes', 'directory');
    expect(resolveTreeEntryDropEffect(fakeDropEvent() as unknown as DragEvent, '/ws/a.md')).toBe(
      'none',
    );

    startDrag('/ws/a.md', 'markdown');
    expect(resolveTreeEntryDropEffect(fakeDropEvent() as unknown as DragEvent, '/ws/a.md')).toBe(
      'none',
    );
  });
});

describe('buildWikilinkTarget', () => {
  it('keeps the ./ prefix for same-directory files', () => {
    expect(buildWikilinkTarget('/ws/blog', '/ws/blog/a.md')).toBe('./a.md');
  });

  it('uses ../ for sibling directories', () => {
    expect(buildWikilinkTarget('/ws/blog/notes', '/ws/blog/a.md')).toBe('../a.md');
  });

  it('falls back to the absolute path across drives', () => {
    expect(buildWikilinkTarget('/ws/blog', 'D:/other/a.md')).toBe('D:/other/a.md');
  });
});

describe('isSamePath', () => {
  it('ignores separator style and trailing slashes', () => {
    expect(isSamePath('/ws/a.md', '/ws/a.md/')).toBe(true);
    expect(isSamePath('C:\\ws\\a.md', 'C:/ws/a.md')).toBe(true);
  });

  it('compares windows drives case-insensitively', () => {
    expect(isSamePath('C:/WS/a.md', 'c:/ws/a.md')).toBe(true);
  });

  it('keeps posix paths case-sensitive', () => {
    expect(isSamePath('/ws/A.md', '/ws/a.md')).toBe(false);
  });
});
