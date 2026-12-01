import { describe, expect, it } from 'vitest';
import { describeDroppedResources, sanitizeMarkdownForAi } from '../ai-context';

describe('sanitizeMarkdownForAi', () => {
  it('keeps document text and remote images untouched', () => {
    const input = '# 标题\n\n正文内容\n\n![远程](https://example.com/a.png)';
    const result = sanitizeMarkdownForAi(input);
    expect(result.markdown).toBe(input);
    expect(result.droppedImages).toBe(0);
    expect(result.droppedFileLinks).toBe(0);
  });

  it('downgrades local image references to text placeholders', () => {
    const result = sanitizeMarkdownForAi('内容\n\n![流程图](./images/flow.png)\n\n结尾');
    expect(result.droppedImages).toBe(1);
    expect(result.markdown).toContain('[图片：流程图]');
    expect(result.markdown).not.toContain('./images/flow.png');
    // 其余正文保持完整，AI 仍可分析。
    expect(result.markdown).toContain('内容');
    expect(result.markdown).toContain('结尾');
  });

  it('falls back to file name when alt text is empty', () => {
    const result = sanitizeMarkdownForAi('![](assets/pic-01.jpg)');
    expect(result.markdown).toContain('[图片：pic-01.jpg]');
  });

  it('keeps link text but drops local file destinations', () => {
    const result = sanitizeMarkdownForAi('详见[附件](./files/report.pdf)说明');
    expect(result.droppedFileLinks).toBe(1);
    expect(result.markdown).toBe('详见附件说明');
  });

  it('keeps remote links and in-page anchors', () => {
    const input = '[官网](https://example.com) [章节](#overview)';
    const result = sanitizeMarkdownForAi(input);
    expect(result.markdown).toBe(input);
    expect(result.droppedFileLinks).toBe(0);
  });

  it('does not touch content inside code blocks or inline code', () => {
    const input =
      '```md\n![示例](./img/a.png)\n```\n\n以及行内 `![](./b.png)` 示例';
    const result = sanitizeMarkdownForAi(input);
    expect(result.markdown).toBe(input);
    expect(result.droppedImages).toBe(0);
  });

  it('handles image titles and angle-bracket destinations', () => {
    const result = sanitizeMarkdownForAi('![截图](<./shots/s1.png> "标题")');
    expect(result.droppedImages).toBe(1);
    expect(result.markdown).toContain('[图片：截图]');
  });

  it('returns empty result for empty input', () => {
    expect(sanitizeMarkdownForAi('')).toEqual({
      markdown: '',
      droppedImages: 0,
      droppedFileLinks: 0,
    });
  });
});

describe('describeDroppedResources', () => {
  it('summarizes dropped resources for the model', () => {
    const text = describeDroppedResources({
      markdown: '',
      droppedImages: 2,
      droppedFileLinks: 1,
    });
    expect(text).toContain('2 张本地图片');
    expect(text).toContain('1 个本地文件链接');
  });

  it('returns empty string when nothing was dropped', () => {
    expect(
      describeDroppedResources({ markdown: '', droppedImages: 0, droppedFileLinks: 0 }),
    ).toBe('');
  });
});
