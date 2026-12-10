/**
 * Wikilink 解析状态装饰
 *
 * 遍历文档中的 wikilink 节点，根据 basename 解析结果添加 class：
 * - 已解析 → `mk-wikilink-resolved`（实线下划线）
 * - 未解析 → `mk-wikilink-unresolved`（虚线下划线 + 淡化）
 *
 * 索引由 useWorkspaceSession 在文件树变化时重建。
 */
import { Extension } from '@tiptap/vue-3';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { Node as PMNode } from '@tiptap/pm/model';
import { wikilinkResolver } from '../../../../services/wikilink-resolver';

const wikilinkDecorationKey = new PluginKey<DecorationSet>('wikilinkDecoration');

function buildDecorations(doc: PMNode): DecorationSet {
  const decorations: Decoration[] = [];

  doc.descendants((node, pos) => {
    if (node.type.name !== 'wikilink') return true;

    const target = (node.attrs.target as string) || '';
    const resolved = wikilinkResolver.resolve(target);
    const className = resolved ? 'mk-wikilink-resolved' : 'mk-wikilink-unresolved';

    decorations.push(
      Decoration.inline(pos, pos + node.nodeSize, {
        class: className,
      }),
    );
    return true;
  });

  return DecorationSet.create(doc, decorations);
}

export const WikilinkDecoration = Extension.create({
  name: 'wikilinkDecoration',

  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key: wikilinkDecorationKey,
        state: {
          init(_, state) {
            return buildDecorations(state.doc);
          },
          apply(tr, oldState) {
            if (tr.docChanged) {
              return buildDecorations(tr.doc);
            }
            return oldState;
          },
        },
        props: {
          decorations(state) {
            return wikilinkDecorationKey.getState(state);
          },
        },
      }),
    ];
  },
});
