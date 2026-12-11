/**
 * 缩写「整词」匹配（解析器与编辑器共用）
 *
 * 边界规则移植自 markdown-it-abbr：Unicode 标点(P) / 分隔符(Z) / 一组特殊字符，
 * 长标签优先。解析链路（markdown/plugins/abbr.ts）与编辑期实时 mark 化
 * （extensions/abbreviation.ts）都走这里，保证「打开时」与「编辑时」结果一致。
 */
import MarkdownIt from 'markdown-it';

/** markdown-it-abbr 的「非词字符」边界：Unicode 标点(P) + 分隔符(Z) + 特殊字符 */
const OTHER_CHARS = ' \r\n$+<=>^`|~';

function escapeRE(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const P_SRC = new MarkdownIt().utils.lib.ucmicro.P.source;
const Z_SRC = new MarkdownIt().utils.lib.ucmicro.Z.source;
const OTHER_CLASS = `[${OTHER_CHARS
  .split('')
  .map(escapeRE)
  .join('')}]`;

/** 前边界：行首 ^ 或标点/分隔符/特殊字符 */
const LEADING_BOUNDARY = `(^|${P_SRC}|${Z_SRC}|${OTHER_CLASS})`;
/** 尾边界：行尾 $ 或标点/分隔符/特殊字符（须含 $ 锚点，标签在行尾时才能匹配） */
const TRAILING_BOUNDARY = `($|${P_SRC}|${Z_SRC}|${OTHER_CLASS})`;

export interface AbbrSpan {
  /** 标签在文本中的起始偏移（含） */
  start: number;
  /** 标签在文本中的结束偏移（不含） */
  end: number;
  /** 全称 */
  title: string;
}

/** 按标签集合缓存编译结果；key 为按长度降序拼接的标签串 */
const regexCache = new Map<string, RegExp>();

function getAbbrRegex(labels: string[]): RegExp | null {
  if (labels.length === 0) return null;
  const sorted = [...labels].sort((a, b) => b.length - a.length);
  const key = sorted.join('\u0000');
  let re = regexCache.get(key);
  if (!re) {
    re = new RegExp(
      `${LEADING_BOUNDARY}(${sorted.map(escapeRE).join('|')})(${TRAILING_BOUNDARY})`,
      'g',
    );
    // 简单的容量上限：定义频繁增删时避免缓存无限增长
    if (regexCache.size > 64) regexCache.clear();
    regexCache.set(key, re);
  }
  re.lastIndex = 0;
  return re;
}

/**
 * 在纯文本中找全部缩写引用（整词边界、长标签优先）。
 *
 * 每次命中后把 lastIndex 回退到标签末尾，让尾边界字符同时充当下一段的前边界
 * —— 这样 `HTML,CSS` 这种紧挨着的两个标签都能命中（原实现会漏掉后一个）。
 */
export function findAbbrSpans(
  text: string,
  defs: Record<string, string> | Map<string, string>,
): AbbrSpan[] {
  const map = defs instanceof Map ? defs : new Map(Object.entries(defs));
  const re = getAbbrRegex([...map.keys()]);
  if (!re || !text) return [];

  const spans: AbbrSpan[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const start = m.index + m[1].length;
    const end = start + m[2].length;
    spans.push({ start, end, title: map.get(m[2]) ?? '' });
    re.lastIndex = end;
  }
  return spans;
}
