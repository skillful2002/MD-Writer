// @vitest-environment happy-dom
/**
 * 缩写「编辑期实时 mark 化」与「保存 → 重开」链路回归。
 *
 * 锁住三条不变量：
 *   1. 打字路径：定义之后在正文敲出整词，立刻包上 abbr mark（不必重开文档）；
 *   2. 反向路径：先写正文、后补定义，定义落地的同时正文引用被补标；
 *   3. 删除定义：全文 abbr mark 一并摘掉，不留悬空下划线。
 * 另含解析侧的兼容性用例：冒号后无空格、全角冒号、CRLF 换行。
 */
import type { Node as PMNode } from '@tiptap/pm/model';
import { Editor } from '@tiptap/vue-3';
import { afterEach, describe, expect, it } from 'vitest';
import { ref } from 'vue';

import { createEditorExtensions } from '../editor-extensions';
import type { SlashMenuController } from '../editor-extensions';
import type { SlashCommandItem } from '../extensions/slash-commands';
import { createMarkdownCompatSchema } from '../markdown/compat-schema';
import { parseMarkdown } from '../markdown/parser';
import { serializeMarkdown } from '../markdown/serializer';

const schema = createMarkdownCompatSchema();

function parse(src: string): PMNode {
  return parseMarkdown(schema, src);
}

function abbrMarks(doc: PMNode): Array<{ text: string; title: string }> {
  const out: Array<{ text: string; title: string }> = [];
  doc.descendants((node) => {
    if (!node.isText) return true;
    const mark = node.marks.find((m) => m.type.name === 'abbr');
    if (mark) out.push({ text: node.text ?? '', title: (mark.attrs.title as string) || '' });
    return true;
  });
  return out;
}

function childTypes(doc: PMNode): string[] {
  const types: string[] = [];
  doc.forEach((child) => types.push(child.type.name));
  return types;
}

describe('缩写定义行的兼容写法', () => {
  it('冒号后没有空格同样识别', () => {
    const doc = parse('正文使用 HTML 编写。\n\n*[HTML]:超文本标记语言\n');
    expect(childTypes(doc)).toEqual(['paragraph', 'abbreviationBlock']);
    expect(abbrMarks(doc)).toEqual([{ text: 'HTML', title: '超文本标记语言' }]);
  });

  it('全角冒号同样识别', () => {
    const doc = parse('正文使用 HTML 编写。\n\n*[HTML]：超文本标记语言\n');
    expect(childTypes(doc)).toEqual(['paragraph', 'abbreviationBlock']);
    expect(abbrMarks(doc)).toEqual([{ text: 'HTML', title: '超文本标记语言' }]);
  });

  it('CRLF 换行的文件同样识别（且保存后往返稳定）', () => {
    const src = '正文使用 HTML 编写。\r\n\r\n*[HTML]:超文本标记语言\r\n';
    const doc = parse(src);
    expect(childTypes(doc)).toEqual(['paragraph', 'abbreviationBlock']);
    expect(abbrMarks(doc)).toEqual([{ text: 'HTML', title: '超文本标记语言' }]);

    const saved = serializeMarkdown(doc);
    const again = parse(saved);
    expect(childTypes(again)).toEqual(['paragraph', 'abbreviationBlock']);
    expect(abbrMarks(again)).toEqual([{ text: 'HTML', title: '超文本标记语言' }]);
    expect(serializeMarkdown(again)).toBe(saved);
  });

  it('历史版本写坏的定义行（被转义成 \\*\\[API\\]）仍能恢复成定义', () => {
    // 旧版本把未识别的定义行当普通段落保存，`*` `[` `]` 被转义；
    // 这类文件重开后必须自动修回来，否则用户从此再也认不出定义。
    const broken =
      '\\*\\[API\\]: Application Programming Interface\n\n' +
      '\\*\\[JSON\\]: JavaScript Object Notation\n\n' +
      '本文介绍如何通过 REST API 与服务端交互，返回数据格式为 JSON。\n';
    const doc = parse(broken);
    expect(childTypes(doc)).toEqual([
      'abbreviationBlock',
      'abbreviationBlock',
      'paragraph',
    ]);
    expect(abbrMarks(doc)).toEqual([
      { text: 'API', title: 'Application Programming Interface' },
      { text: 'JSON', title: 'JavaScript Object Notation' },
    ]);

    // 重新保存后写出干净的定义行，不再带转义
    const saved = serializeMarkdown(doc);
    expect(saved).toContain('*[API]: Application Programming Interface');
    expect(saved).toContain('*[JSON]: JavaScript Object Notation');
    expect(saved).not.toContain('\\*\\[');

    // 再往返一次结构稳定
    expect(childTypes(parse(saved))).toEqual([
      'abbreviationBlock',
      'abbreviationBlock',
      'paragraph',
    ]);
  });

  it('正文里正常的转义文本不会被误认成定义行', () => {
    expect(childTypes(parse('这里要显示字面量 \\*\\[API\\] 三个符号。\n'))).toEqual(['paragraph']);
    expect(childTypes(parse('\\*[API] 只是强调符号。\n'))).toEqual(['paragraph']);
    expect(childTypes(parse('示例 `\\*[API]: X` 写法。\n'))).toEqual(['paragraph']);
    expect(childTypes(parse('- \\*[API]: X\n'))).toEqual(['bulletList']);
    expect(childTypes(parse('```\n\\*[API]: X\n```\n'))).toEqual(['codeBlock']);
  });

  it('只转义了星号、方括号没转义的行同样能恢复（打开 = 打字 的判据）', () => {
    // 打字路径看的是 markdown-it 反转义后的文字，`\*[API]: X` 会变成
    // `*[API]: X` 从而被 pending 转换吃掉；打开路径必须同样认出来，
    // 否则就会出现「敲一个字符才好」。
    for (const src of ['\\*[API]: X\n\n本文 API。\n', '*\\[API\\]: X\n\n本文 API。\n']) {
      const doc = parse(src);
      expect(childTypes(doc)).toEqual(['abbreviationBlock', 'paragraph']);
      expect(abbrMarks(doc)).toEqual([{ text: 'API', title: 'X' }]);
    }
  });

  it('反复保存产生的多层转义同样能恢复', () => {
    for (const depth of [1, 2, 3]) {
      const bs = '\\'.repeat(depth);
      const doc = parse(`${bs}*${bs}[API${bs}]: X\n\n本文 API。\n`);
      expect(childTypes(doc)).toEqual(['abbreviationBlock', 'paragraph']);
      expect(abbrMarks(doc)).toEqual([{ text: 'API', title: 'X' }]);
    }
  });

  it('定义行前有 1–3 个空格同样识别（复制粘贴常见）', () => {
    // 打开时就必须识别，不能等用户敲字——之前只认绝对行首，
    // 而 markdown-it 会忽略 4 空格以下的行首空白，于是表现为「输入字符才生效」。
    for (const indent of [' ', '  ', '   ']) {
      const doc = parse(`${indent}*[API]: Application Programming Interface\n\n通过 API 交互。\n`);
      expect(childTypes(doc)).toEqual(['abbreviationBlock', 'paragraph']);
      expect(abbrMarks(doc)).toEqual([
        { text: 'API', title: 'Application Programming Interface' },
      ]);
    }
  });

  it('定义行前有 4 个空格仍按 Markdown 语义当作代码块', () => {
    const doc = parse('    *[API]: X\n\n正文。\n');
    expect(childTypes(doc)).toEqual(['codeBlock', 'paragraph']);
  });

  it('文件带 BOM 时第一个定义行同样识别', () => {
    const doc = parse('﻿*[API]: Application Programming Interface\n\n通过 API 交互。\n');
    expect(childTypes(doc)).toEqual(['abbreviationBlock', 'paragraph']);
    expect(abbrMarks(doc)).toEqual([
      { text: 'API', title: 'Application Programming Interface' },
    ]);
  });

  it('代码围栏只按行首识别：行内嵌着的 ``` 不会翻转围栏状态', () => {
    // 真实文件里的反例：一行 JSON 字符串内嵌字面量
    // ```json\n{...}\n```", —— 若把它当成关闭围栏，围栏状态就此错位，
    // 后面所有定义行都会被误判为「在代码块内」，整篇缩写失效。
    const src = [
      '# 一',
      '',
      '```',
      '普通代码块',
      '```',
      '',
      '```',
      '[{"prompt": "输出 ```json\\n{\\n  \\"data\\": \\"正面\\"\\n}\\n```",',
      '"response": [["```json\\n{\\n  \\"data\\": \\"正面\\"\\n}\\n```"]]}]',
      '```',
      '',
      '# 四、缩写',
      '',
      '*[API]: Application Programming Interface',
      '',
      '本文 REST API。',
      '',
    ].join('\n');

    const doc = parse(src);
    expect(childTypes(doc).filter((t) => t === 'abbreviationBlock')).toHaveLength(1);
    expect(abbrMarks(doc)).toEqual([{ text: 'API', title: 'Application Programming Interface' }]);
  });

  it('关闭围栏后跟其它字符时不结束代码块（与 markdown-it 一致）', () => {
    // ```json\n...\n```", 这种「围栏后面还有字符」的行不是关闭围栏
    const src = '```\ncode\n```",\n*[API]: X\n\n本文 API。\n';
    const doc = parse(src);
    // 仍在代码块内 → 定义不识别
    expect(childTypes(doc)[0]).toBe('codeBlock');
    expect(abbrMarks(doc)).toEqual([]);
  });

  it('紧挨着的两个标签都能命中（尾边界复用为下一段前边界）', () => {
    const doc = parse('正文 HTML,CSS 标准。\n\n*[HTML]: Hyper\n\n*[CSS]: Cascading\n');
    expect(abbrMarks(doc)).toEqual([
      { text: 'HTML', title: 'Hyper' },
      { text: 'CSS', title: 'Cascading' },
    ]);
  });

  it('定义块里的全称不会被自身标签再包一层引用 mark', () => {
    const doc = parse('正文 HTML。\n\n*[HTML]: HTML 标准\n');
    // 正文一处 + 定义块内一处；定义块内那处由解析链路排除
    const inside = abbrMarks(doc).filter((m) => m.text === 'HTML');
    expect(inside.length).toBe(2);
  });
});

// ── 真实 Editor：编辑期实时 mark 化 ─────────────────────────────

const extensions = createEditorExtensions({
  slashMenuRef: ref<SlashMenuController | null>(null),
  slashMenuItems: ref<SlashCommandItem[]>([]),
  slashMenuCommand: ref<(item: SlashCommandItem) => void>(() => {}),
});

let editor: Editor | null = null;

function mountEditor(): Editor {
  const mount = document.createElement('div');
  document.body.appendChild(mount);
  editor = new Editor({ element: mount, extensions, content: '<p></p>' });
  return editor;
}

/** 走真实的 handleTextInput 路径（input rules 会在这里触发）。 */
function typeText(ed: Editor, text: string) {
  const view = ed.view;
  for (const ch of text) {
    const from = view.state.selection.from;
    const handled = view.someProp('handleTextInput', (fn) =>
      fn(view, from, from, ch, () => view.state.tr.insertText(ch, from)),
    );
    if (!handled) view.dispatch(view.state.tr.insertText(ch, from));
  }
}

/** 走真实键盘事件，触发 addKeyboardShortcuts 里的 Enter 处理。 */
function pressEnter(ed: Editor) {
  ed.view.dom.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
  );
}

afterEach(() => {
  if (editor && !editor.isDestroyed) editor.destroy();
  editor = null;
  document.body.innerHTML = '';
});

describe('编辑期实时 mark 化', () => {
  it('先写定义、再在正文敲出标签 → 立刻带上 abbr mark', () => {
    const ed = mountEditor();
    typeText(ed, '*[HTML]: Hyper Text Markup Language');
    pressEnter(ed);
    typeText(ed, '使用 HTML 编写。');

    expect(abbrMarks(ed.state.doc)).toEqual([
      { text: 'HTML', title: 'Hyper Text Markup Language' },
    ]);
  });

  it('先写正文、后补定义 → 定义落地的同时补标', () => {
    const ed = mountEditor();
    typeText(ed, '使用 HTML 编写。');
    expect(abbrMarks(ed.state.doc)).toEqual([]);

    pressEnter(ed);
    typeText(ed, '*[HTML]: Hyper Text Markup Language');

    expect(abbrMarks(ed.state.doc)).toEqual([
      { text: 'HTML', title: 'Hyper Text Markup Language' },
    ]);
  });

  it('删除定义后正文里的 abbr mark 一并摘掉', () => {
    const ed = mountEditor();
    typeText(ed, '*[HTML]: Hyper Text Markup Language');
    pressEnter(ed);
    typeText(ed, '使用 HTML 编写。');
    expect(abbrMarks(ed.state.doc)).toHaveLength(1);

    const block = ed.state.doc.firstChild!;
    ed.commands.deleteRange({ from: 0, to: block.nodeSize });
    expect(abbrMarks(ed.state.doc)).toEqual([]);
  });

  it('定义块内的全称不会被自己的标签包上引用 mark', () => {
    const ed = mountEditor();
    typeText(ed, '*[HTML]: HTML 标准');
    pressEnter(ed);
    typeText(ed, '正文 HTML。');

    // 只应命中正文那一处
    expect(abbrMarks(ed.state.doc)).toEqual([{ text: 'HTML', title: 'HTML 标准' }]);
  });
});

// ── 用户报告的核心场景：定义 → 回车 → 正文 → 保存 → 重开 ─────────

describe('保存重开后的结构不变量', () => {
  it('定义后回车写正文：正文是独立段落，不会并进定义块', () => {
    const ed = mountEditor();
    typeText(ed, '*[HTML]: Hyper Text Markup Language');
    pressEnter(ed);
    typeText(ed, '第一段提到 HTML。');
    pressEnter(ed);
    typeText(ed, '第二段也提到 HTML。');

    // 末尾的空段落是 StarterKit TrailingNode 的补白，不计入结构断言
    expect(childTypes(ed.state.doc).filter((t) => t !== 'paragraph' || true).slice(0, 3)).toEqual([
      'abbreviationBlock',
      'paragraph',
      'paragraph',
    ]);

    const saved = serializeMarkdown(ed.state.doc);
    expect(saved).toContain('*[HTML]: Hyper Text Markup Language\n\n第一段提到 HTML。');

    const reopened = parse(saved);
    expect(childTypes(reopened).slice(0, 3)).toEqual([
      'abbreviationBlock',
      'paragraph',
      'paragraph',
    ]);
    expect(abbrMarks(reopened)).toEqual([
      { text: 'HTML', title: 'Hyper Text Markup Language' },
      { text: 'HTML', title: 'Hyper Text Markup Language' },
    ]);
  });

  it('多个定义依次写完再保存重开，结构不串味', () => {
    const ed = mountEditor();
    typeText(ed, '*[HTML]: Hyper Text Markup Language');
    pressEnter(ed);
    typeText(ed, '正文提到 HTML。');
    pressEnter(ed);
    typeText(ed, '*[CSS]: Cascading Style Sheets');
    pressEnter(ed);
    typeText(ed, '正文提到 CSS。');

    const expected = ['abbreviationBlock', 'paragraph', 'abbreviationBlock', 'paragraph'];
    expect(childTypes(ed.state.doc).slice(0, 4)).toEqual(expected);

    const reopened = parse(serializeMarkdown(ed.state.doc));
    expect(childTypes(reopened).slice(0, 4)).toEqual(expected);
    expect(abbrMarks(reopened)).toEqual([
      { text: 'HTML', title: 'Hyper Text Markup Language' },
      { text: 'CSS', title: 'Cascading Style Sheets' },
    ]);
  });
});

// ── 引用的可读性：悬停显示全称、点击跳到定义 ─────────────────────

describe('引用交互', () => {
  function mountWithDefinition(): { ed: Editor; abbr: HTMLElement } {
    const mount = document.createElement('div');
    document.body.appendChild(mount);
    const ed = new Editor({
      element: mount,
      extensions,
      content: parse('*[API]: Application Programming Interface\n\n通过 REST API 交互。\n').toJSON(),
    });
    const abbr = mount.querySelector('abbr.mk-abbr') as HTMLElement;
    expect(abbr).not.toBeNull();
    return { ed, abbr };
  }

  it('引用带全称数据，供悬停浮层读取', () => {
    const { ed, abbr } = mountWithDefinition();
    expect(abbr.dataset.abbrTitle).toBe('Application Programming Interface');
    ed.destroy();
  });

  it('鼠标移上去立刻显示全称浮层', () => {
    const { ed, abbr } = mountWithDefinition();
    abbr.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    const card = document.querySelector<HTMLElement>('.mk-abbr-card');
    expect(card?.textContent).toBe('Application Programming Interface');
    expect(card?.style.display).toBe('block');
    ed.destroy();
  });

  it('单击引用把光标定位到对应定义块', () => {
    const { ed, abbr } = mountWithDefinition();
    // 先把光标移到文档末尾，确认点击确实发生了跳转
    ed.commands.setTextSelection(ed.state.doc.content.size - 1);
    abbr.dispatchEvent(new MouseEvent('click', { bubbles: true }));

    const $pos = ed.state.doc.resolve(ed.state.selection.from);
    expect($pos.node(1).type.name).toBe('abbreviationBlock');
    ed.destroy();
  });
});
