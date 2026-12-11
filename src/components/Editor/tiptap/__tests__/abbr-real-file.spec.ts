// @vitest-environment happy-dom
/**
 * 多围栏文档里的缩写回归。
 *
 * 背景：真实笔记里一篇文档同时含普通代码块、内嵌三连反引号字面量的 JSON 代码块、
 * 数学块、mermaid 图与缩写定义。preprocessor 若把「行内嵌着的三连反引号」当成
 * 关闭围栏，围栏状态就会翻转，后面所有 `*[标签]: 全称` 都被判定在代码块内、
 * 整片跳过——打开文档时缩写定义全部退化成普通段落。
 *
 * 这里把那份笔记的最小结构内联为常量，不引入外部 fixture 文件。
 */
import { describe, expect, it } from 'vitest';

import { createMarkdownCompatSchema } from '../markdown/compat-schema';
import { parseMarkdown } from '../markdown/parser';
import { serializeMarkdown } from '../markdown/serializer';

const schema = createMarkdownCompatSchema();

/** 与真实笔记同构：JSON 代码块内嵌三连反引号字面量，其后才是缩写定义 */
const DOC = [
  '# 一、记录',
  '',
  '示例段落一。',
  '',
  '2、输入一条命令，回车：',
  '',
  '```',
  '禁止示例命令',
  '',
  '示例命令输出',
  '```',
  '',
  '3、重启即可生效。',
  '',
  '```',
  '[{"prompt": "你是一个人工智能助手",',
  '"response": [["```json\\n{\\n  \\"data\\": \\"正面\\"\\n}\\n```"]]}]',
  '```',
  '',
  '# 二、公式',
  '',
  '$$',
  'a+sqrt(x^2)',
  '$$',
  '',
  '#  三、图形',
  '',
  '```mermaid',
  'flowchart TD',
  '    A([开始]) --> B{收到请求?}',
  '    B -- 是 --> C[解析参数]',
  '    B -- 否 --> Z([结束])',
  '```',
  '',
  '#  四、缩写与引用',
  '',
  '\\*\\[API\\]: Application Programming Interface',
  '',
  '\\*\\[JSON\\]: JavaScript Object Notation',
  '',
  ' ',
  '',
  '本文介绍如何通过 REST API 与服务端交互，返回数据格式为 JSON',
  '',
].join('\n');

describe('多围栏文档里的缩写', () => {
  it('打开时缩写定义被识别为定义块', () => {
    const doc = parseMarkdown(schema, DOC);
    const types: string[] = [];
    doc.forEach((n) => types.push(n.type.name));
    expect(types.filter((t) => t === 'abbreviationBlock')).toHaveLength(2);

    const labels: string[] = [];
    doc.descendants((n) => {
      if (n.type.name === 'abbreviationBlock') labels.push(n.attrs.label as string);
      return true;
    });
    expect(labels).toEqual(['API', 'JSON']);
  });

  it('正文引用在打开时即带 abbr mark', () => {
    const doc = parseMarkdown(schema, DOC);
    const marks: string[] = [];
    doc.descendants((n) => {
      if (n.isText && n.marks.some((m) => m.type.name === 'abbr')) marks.push(n.text ?? '');
      return true;
    });
    expect(marks).toEqual(['API', 'JSON']);
  });

  it('重新保存写出干净的定义行，且再次打开结构稳定', () => {
    const saved = serializeMarkdown(parseMarkdown(schema, DOC));
    expect(saved).toContain('*[API]: Application Programming Interface');
    expect(saved).toContain('*[JSON]: JavaScript Object Notation');
    expect(saved).not.toContain('\\*\\[');

    const reopened = parseMarkdown(schema, saved);
    const types: string[] = [];
    reopened.forEach((n) => types.push(n.type.name));
    expect(types.filter((t) => t === 'abbreviationBlock')).toHaveLength(2);
  });
});
