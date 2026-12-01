import MarkdownIt from 'markdown-it';
import hljs from 'highlight.js';

/**
 * AI 消息 Markdown 渲染器（Dock 消息气泡内）。
 * 独立于编辑器 parser（不走 ProseMirror），输出受限 HTML 字符串。
 *
 * 安全边界：
 * - `html: false` 禁用原始 HTML 标签（防 XSS 注入）
 * - linkify 开启：对话中的 URL 自动转链接（markdown-it 默认添加 rel）
 * - 代码块经 highlight.js 高亮（语言未知时自动检测，失败降级转义文本）
 * - 主题 CSS 由 MarkdownEditor.vue 全局引入（github.css + 深色覆盖），此处不重复导入
 */
const renderer = new MarkdownIt({
  html: false,
  linkify: true,
  breaks: true, // 对话习惯：单换行转 <br>
});

renderer.set({
  highlight(code: string, lang: string): string {
    try {
      if (lang && hljs.getLanguage(lang)) {
        return hljs.highlight(code, { language: lang }).value;
      }
      return hljs.highlightAuto(code).value;
    } catch {
      return '';
    }
  },
});

/** 渲染 AI 消息文本为受限 HTML（配合 v-html 使用）。 */
export function renderAiMessageMarkdown(text: string): string {
  return renderer.render(text);
}
