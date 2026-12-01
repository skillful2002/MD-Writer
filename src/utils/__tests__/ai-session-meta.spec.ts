import { describe, expect, it } from 'vitest';
import {
  buildSessionTitle,
  extractQuotedContent,
  isQuotedContentLong,
  QUOTED_CONTENT_COLLAPSE_THRESHOLD,
} from '../ai-session-meta';
import type { AiChatMessage } from '../../services/tauri/ai';

describe('ai-session-meta', () => {
  it('extracts quoted content from user source context', () => {
    const ctx: AiChatMessage[] = [
      { role: 'user', content: '以下是我引用的选区内容：\n\nfunction foo() {}' },
    ];
    expect(extractQuotedContent(ctx)).toBe('function foo() {}');
  });

  it('falls back to document full-text marker', () => {
    const ctx: AiChatMessage[] = [
      { role: 'user', content: '文档全文：\n# 标题\n正文' },
    ];
    expect(extractQuotedContent(ctx)).toBe('# 标题\n正文');
  });

  it('returns empty when no quoted content', () => {
    expect(extractQuotedContent([{ role: 'user', content: '请润色' }])).toBe('');
    expect(extractQuotedContent(null)).toBe('');
  });

  it('builds a descriptive title from quoted subject', () => {
    const title = buildSessionTitle('function foo() { return 1; }', '润色', '选区改写');
    expect(title).toContain('选区改写');
    expect(title).toContain('function foo()');
  });

  it('uses instruction when no quoted content', () => {
    const title = buildSessionTitle('', '请总结这篇文档的核心内容', '全文总结');
    expect(title).toContain('全文总结');
    expect(title).toContain('请总结');
  });

  it('falls back to feature name when nothing else', () => {
    expect(buildSessionTitle('', '', '选区改写')).toBe('选区改写');
  });

  it('flags long quoted content for collapsing', () => {
    expect(isQuotedContentLong('短内容')).toBe(false);
    expect(isQuotedContentLong('a'.repeat(QUOTED_CONTENT_COLLAPSE_THRESHOLD))).toBe(false);
    expect(isQuotedContentLong('a'.repeat(QUOTED_CONTENT_COLLAPSE_THRESHOLD + 1))).toBe(true);
    expect(isQuotedContentLong(null)).toBe(false);
  });
});
