import { describe, expect, it } from 'vitest';
import { renderAiMessageMarkdown } from '../ai-markdown';

describe('ai message markdown renderer', () => {
  it('renders headings, bold and lists', () => {
    const html = renderAiMessageMarkdown('# 标题\n\n**重点** 和 *次重点*\n\n- 列表项');
    expect(html).toContain('<h1>标题</h1>');
    expect(html).toContain('<strong>重点</strong>');
    expect(html).toContain('<em>次重点</em>');
    expect(html).toContain('<li>列表项</li>');
  });

  it('renders fenced code blocks with hljs classes', () => {
    const html = renderAiMessageMarkdown('```js\nconst a = 1;\n```');
    expect(html).toContain('<pre><code class="language-js">');
    expect(html).toContain('hljs-keyword');
  });

  it('escapes raw html (security boundary)', () => {
    const html = renderAiMessageMarkdown('<img src=x onerror=alert(1)>\n\n<script>alert(2)</script>');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<script>');
    // 被转义为文本实体
    expect(html).toContain('&lt;img');
  });

  it('strips raw html inside inline text but keeps surrounding markdown', () => {
    const html = renderAiMessageMarkdown('**bold** <b>not bold</b>');
    expect(html).toContain('<strong>bold</strong>');
    expect(html).not.toContain('<b>');
  });

  it('renders links with linkify', () => {
    const html = renderAiMessageMarkdown('访问 https://example.com 获取');
    expect(html).toContain('<a href="https://example.com"');
  });

  it('handles tables', () => {
    const html = renderAiMessageMarkdown('| a | b |\n| --- | --- |\n| 1 | 2 |');
    expect(html).toContain('<table>');
    expect(html).toContain('<td>1</td>');
  });

  it('plain text without markdown stays plain', () => {
    const html = renderAiMessageMarkdown('简单回复');
    expect(html).toContain('简单回复');
    expect(html).not.toContain('<h');
  });
});
