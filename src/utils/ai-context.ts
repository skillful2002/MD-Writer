/**
 * AI 上下文清洗：把 Markdown 中「模型无法访问的资源引用」降级为文本占位。
 *
 * 背景：全文引用 / 选区引用会把整段 Markdown 原样发给模型。文档里的本地图片、
 * 相对路径附件（`![](./img/a.png)`、`[附件](./files/x.pdf)`）指向的是本机文件，
 * 模型读不到；原样发送会让模型尝试「分析」不存在的资源，或因缺图而忽略整段内容。
 *
 * 这里统一把这类引用降级为描述性文本，保证缺失图片/文件不影响其余内容的正常分析。
 * 远端资源（http/https/data/mailto 等带 scheme 的 URI）保持原样。
 */

export interface AiContextSanitizeResult {
  /** 清洗后的 Markdown（可直接作为 AI 上下文）。 */
  markdown: string;
  /** 被降级的本地图片数量。 */
  droppedImages: number;
  /** 被降级的本地文件链接数量。 */
  droppedFileLinks: number;
}

const IMAGE_PATTERN = /!\[([^\]]*)\]\(([^)]*)\)/g;
const LINK_PATTERN = /\[([^\]]+)\]\(([^)]*)\)/g;
/** 代码块 / 行内代码占位符（清洗时跳过，避免破坏示例代码）。 */
const CODE_PATTERN = /```[\s\S]*?```|`[^`\n]*`/g;

/** 从 `url "title"` 形式的目标中取出真正的 URL。 */
function parseDestination(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('<')) {
    const end = trimmed.indexOf('>');
    if (end > 0) {
      return trimmed.slice(1, end);
    }
  }
  return trimmed.split(/\s+/)[0] ?? '';
}

/** 是否带 scheme 或协议相对（`//host/x`）——这类资源模型侧可访问或本身可读。 */
function isAddressableUri(href: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//');
}

/** 取路径末段作为占位标签（alt 为空时兜底）。 */
function baseName(href: string): string {
  const clean = href.split('#')[0].split('?')[0];
  const parts = clean.split('/');
  return parts[parts.length - 1] || clean;
}

/** 代码块占位符前缀（用不可能出现在正文里的私用区字符包裹）。 */
const CODE_SLOT_PREFIX = '\uE000AICODE';
const CODE_SLOT_SUFFIX = '\uE001';
const CODE_SLOT_PATTERN = /\uE000AICODE(\d+)\uE001/g;

/** 把代码块/行内代码临时抽出来，返回清洗用文本与还原函数。 */
function protectCodeBlocks(markdown: string): {
  text: string;
  restore: (value: string) => string;
} {
  const slots: string[] = [];
  const text = markdown.replace(CODE_PATTERN, (match) => {
    slots.push(match);
    return `${CODE_SLOT_PREFIX}${slots.length - 1}${CODE_SLOT_SUFFIX}`;
  });
  return {
    text,
    restore: (value: string) =>
      value.replace(CODE_SLOT_PATTERN, (_match, index: string) => slots[Number(index)] ?? ''),
  };
}

/**
 * 清洗 Markdown 供 AI 分析：
 * - 本地/相对路径图片 → `[图片：alt 或文件名]`
 * - 本地/相对路径文件链接 → 只保留链接文字
 * - 远端资源、代码块内容保持原样
 */
export function sanitizeMarkdownForAi(markdown: string): AiContextSanitizeResult {
  if (!markdown) {
    return { markdown: '', droppedImages: 0, droppedFileLinks: 0 };
  }

  const { text, restore } = protectCodeBlocks(markdown);
  let droppedImages = 0;
  let droppedFileLinks = 0;

  let output = text.replace(IMAGE_PATTERN, (match, alt: string, rawDest: string) => {
    const href = parseDestination(rawDest);
    if (!href || isAddressableUri(href)) {
      return match;
    }
    droppedImages += 1;
    const label = alt.trim() || baseName(href) || '未命名';
    return `[图片：${label}]`;
  });

  output = output.replace(LINK_PATTERN, (match, label: string, rawDest: string) => {
    const href = parseDestination(rawDest);
    if (!href || isAddressableUri(href) || href.startsWith('#')) {
      return match;
    }
    droppedFileLinks += 1;
    return label;
  });

  return {
    markdown: restore(output),
    droppedImages,
    droppedFileLinks,
  };
}

/** 生成「已忽略本地资源」的说明行（无资源被忽略时返回空串）。 */
export function describeDroppedResources(result: AiContextSanitizeResult): string {
  const parts: string[] = [];
  if (result.droppedImages > 0) {
    parts.push(`${result.droppedImages} 张本地图片`);
  }
  if (result.droppedFileLinks > 0) {
    parts.push(`${result.droppedFileLinks} 个本地文件链接`);
  }
  if (parts.length === 0) {
    return '';
  }
  return `（说明：已忽略 ${parts.join('、')}，它们不在模型可访问范围内，不影响其余内容分析。）`;
}
