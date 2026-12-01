import type { AiChatMessage } from '../services/tauri/ai';

/** sourceContext 中「引用内容」的固定前缀（与 AiDock 构建上下文时保持一致）。
 *  顺序：先匹配更具体的「引用的选区」，再「选中的内容」，最后「文档全文」。 */
const QUOTED_CONTENT_MARKERS = [
  '以下是我引用的选区内容：',
  '以下是我选中的内容：',
  '文档全文：',
] as const;

/** 从会话的初始上下文中提取被引用（选区/文档）的正文。
 *  旧会话与新会话都走这里——上下文以自然语言前缀持久化，兼容无需改结构。 */
export function extractQuotedContent(sourceContext: AiChatMessage[] | undefined | null): string {
  if (!sourceContext) {
    return '';
  }
  for (const message of sourceContext) {
    if (message.role !== 'user') {
      continue;
    }
    for (const marker of QUOTED_CONTENT_MARKERS) {
      if (message.content.startsWith(marker)) {
        return message.content.slice(marker.length).trim();
      }
    }
  }
  return '';
}

/** 引用内容超过该长度（字符数）即默认折叠显示，可点击展开；短内容直接完整显示。 */
export const QUOTED_CONTENT_COLLAPSE_THRESHOLD = 120;

/** 引用内容是否需要折叠显示（按字符数，含换行；超长时收缩）。 */
export function isQuotedContentLong(content: string | null | undefined): boolean {
  return Boolean(content && content.length > QUOTED_CONTENT_COLLAPSE_THRESHOLD);
}

/** 清理文本为单行标题素材：去代码块标记、压平换行与空白。 */
function flattenForTitle(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/^[>\s#*-]+/gm, '')
    .replace(/[*_>#]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 为会话生成与内容相符的标题。
 *  - 优先取「被引用内容的首段」（选区/文档正是会话的主题），如「润色 · function foo() {」；
 *  - 没有引用内容时用用户这次输入的指令；
 *  - 都没有则回退到功能名（如「全文总结」）。
 * 结果与功能标签一起截断到 maxLength 个字符，超出加省略号。
 */
export function buildSessionTitle(
  quotedContent: string | undefined | null,
  instruction: string | undefined | null,
  fallback: string,
  maxLength = 32,
): string {
  const subject = flattenForTitle((quotedContent ?? '').trim()).split('\n')[0]
    || flattenForTitle((instruction ?? '').trim());
  if (!subject) {
    return fallback;
  }
  // 功能名+主题，既说明「做了什么」也说明「针对什么」；主题已包含功能名时不重复。
  const raw = subject.includes(fallback) ? subject : `${fallback} · ${subject}`;
  return raw.length > maxLength ? `${raw.slice(0, maxLength)}…` : raw;
}
