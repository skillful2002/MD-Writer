/**
 * 移动文件/目录后重写正文里的相对路径引用。
 *
 * 两种失效同时存在，必须在同一次改写里一起处理：
 *   1. 文档自己换了目录 —— 它引用的图片 / 附件 / 其它文档全部要重新算相对路径；
 *   2. 别的文档引用了被移动的东西 —— 这些链接要跟着改到新位置。
 *
 * 口径与 `wikilinkResolver`、`relativePathFrom` 保持一致：文档里存相对路径，
 * 解析时拼成绝对路径再比对。纯函数，不碰磁盘、不碰 store，便于单测。
 *
 * 有意不做的事：
 *   - 纯 basename 的 wikilink（`[[笔记]]`）由索引命中，移动/重命名都不会失效，不动；
 *   - 代码块与行内代码里的示例链接不动（那是内容，不是引用）；
 *   - 锚点（`#xxx`）、外链协议（http/mailto/data…）、协议相对地址（`//host`）不动。
 */
import { dirname, isAbsolutePath, relativePathFrom, resolveFrom } from '../utils/path';

export interface MovedPathPair {
  /** 移动前的绝对路径（文件，或目录的根） */
  from: string;
  /** 移动后的绝对路径 */
  to: string;
}

export interface RewriteOptions {
  /** 文档在移动前的绝对路径（文档自身没动时与 `docPathAfter` 相同） */
  docPathBefore: string;
  /** 文档在移动后的绝对路径 */
  docPathAfter: string;
  /** 本次移动涉及的路径映射；目录移动只需给出目录根 */
  moved: MovedPathPair[];
}

export interface RewriteResult {
  content: string;
  /** 被改写的引用处数（0 表示原样返回） */
  changes: number;
}

interface PreparedPair {
  from: string;
  to: string;
  fromPrefix: string;
  toPrefix: string;
}

interface TargetContext {
  docDirBefore: string;
  docDirAfter: string;
  docMoved: boolean;
  forward: PreparedPair[];
}

const toPosix = (value: string) => value.replace(/\\/g, '/');

const trimTrailingSlash = (value: string) => (value.length > 1 ? value.replace(/\/+$/, '') : value);

/** 带协议的地址（`https:` / `mailto:` / `data:` …）。Windows 盘符不算协议。 */
const SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

function isExternalScheme(target: string): boolean {
  if (!SCHEME_RE.test(target)) return false;
  return !/^[a-zA-Z]:[\\/]/.test(target);
}

function decodePath(value: string): string {
  if (!/%[0-9a-fA-F]{2}/.test(value)) return value;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function prepareMoved(moved: MovedPathPair[]): {
  forward: PreparedPair[];
  backward: PreparedPair[];
} {
  const pairs: PreparedPair[] = [];
  for (const pair of moved) {
    if (!pair.from || !pair.to) continue;
    const from = trimTrailingSlash(toPosix(pair.from));
    const to = trimTrailingSlash(toPosix(pair.to));
    if (!from || !to || from === to) continue;
    pairs.push({ from, to, fromPrefix: `${from}/`, toPrefix: `${to}/` });
  }
  return {
    // 长路径优先，保证「移动的是子目录」时不会先命中父目录
    forward: [...pairs].sort((a, b) => b.from.length - a.from.length),
    backward: [...pairs].sort((a, b) => b.to.length - a.to.length),
  };
}

function mapForward(path: string, pairs: PreparedPair[]): string | null {
  for (const pair of pairs) {
    if (path === pair.from) return pair.to;
    if (path.startsWith(pair.fromPrefix)) return `${pair.to}${path.slice(pair.from.length)}`;
  }
  return null;
}

function mapBackward(path: string, pairs: PreparedPair[]): string | null {
  for (const pair of pairs) {
    if (path === pair.to) return pair.from;
    if (path.startsWith(pair.toPrefix)) return `${pair.from}${path.slice(pair.to.length)}`;
  }
  return null;
}

/** 把「移动前」的绝对路径映射到「移动后」；不在被移动范围内返回 null。 */
export function mapMovedPath(path: string, moved: MovedPathPair[]): string | null {
  return mapForward(trimTrailingSlash(toPosix(path)), prepareMoved(moved).forward);
}

/**
 * 反推某个「移动后」的路径在移动前是什么。
 *
 * 已落盘的文档没有历史可查，只能靠它反推自己原来的目录，
 * 否则文件自己在被移动的子树里时，算相对路径的基准会错。
 */
export function reverseMapMovedPath(path: string, moved: MovedPathPair[]): string | null {
  return mapBackward(trimTrailingSlash(toPosix(path)), prepareMoved(moved).backward);
}

/** 原写法带 `./` 的保持带 `./`，避免为了一个前缀把整篇 diff 搅乱。 */
function preservePrefixDot(nextPath: string, original: string): string {
  return original.startsWith('./') && !nextPath.startsWith('.') ? `./${nextPath}` : nextPath;
}

/** 改写单个链接目标；不需要改时返回 null。 */
function rewriteLinkTarget(raw: string, ctx: TargetContext): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const bracketed = trimmed.startsWith('<') && trimmed.endsWith('>');
  const body = bracketed ? trimmed.slice(1, -1) : trimmed;
  if (!body || body.startsWith('#')) return null;

  // 锚点 / 查询串原样保留，只动路径部分
  const anchorIndex = body.search(/[?#]/);
  const suffix = anchorIndex === -1 ? '' : body.slice(anchorIndex);
  const pathPart = anchorIndex === -1 ? body : body.slice(0, anchorIndex);
  if (!pathPart || pathPart.startsWith('//') || isExternalScheme(pathPart)) return null;

  const decoded = decodePath(pathPart);
  // 绝对路径不参与改写：Markdown 里以 `/` 开头的地址常见于静态站点（站点根相对），
  // 未必是文件系统路径，按文件搬动去改它风险大于收益。
  if (isAbsolutePath(decoded)) return null;

  const absoluteBefore = resolveFrom(ctx.docDirBefore, decoded);
  if (!absoluteBefore) return null;

  const mapped = mapForward(absoluteBefore, ctx.forward);
  if (mapped === null && !ctx.docMoved) return null;

  const absoluteAfter = mapped ?? absoluteBefore;
  const nextRaw = relativePathFrom(ctx.docDirAfter, absoluteAfter);
  if (!nextRaw) return null;

  let formatted = preservePrefixDot(toPosix(nextRaw), pathPart);
  if (/%[0-9a-fA-F]{2}/.test(pathPart)) {
    formatted = formatted.replace(/ /g, '%20');
  }
  if (formatted === pathPart) return null;
  return bracketed ? `<${formatted}${suffix}>` : `${formatted}${suffix}`;
}

/** wikilink 目标：只处理路径型（`./x.md`、`sub/x.md`、`/abs/x.md`）。 */
function rewriteWikilinkTarget(raw: string, ctx: TargetContext): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const looksLikePath = trimmed.includes('/') || trimmed.includes('\\') || trimmed.startsWith('.');
  if (!looksLikePath) return null;

  const next = rewriteLinkTarget(trimmed, ctx);
  if (!next) return null;

  // 同目录的相对写法必须显式带 `./`，否则会被 resolver 当成 basename 去索引里找
  if (
    !next.startsWith('.') &&
    !next.startsWith('/') &&
    !isExternalScheme(next) &&
    !next.includes('/')
  ) {
    return `./${next}`;
  }
  return next;
}

const INLINE_LINK_RE = /(!?)\[([^\]\n]*)\]\(\s*(<[^>\n]*>|[^()\s]+)(\s+(?:"[^"\n]*"|'[^'\n]*'))?\s*\)/g;
const WIKILINK_RE = /\[\[([^\]\n|]+)(\|[^\]\n]*)?\]\]/g;

function rewriteChunk(chunk: string, ctx: TargetContext, counter: { count: number }): string {
  let out = chunk.replace(
    INLINE_LINK_RE,
    (match: string, bang: string, text: string, url: string, title?: string) => {
      const next = rewriteLinkTarget(url, ctx);
      if (!next) return match;
      counter.count += 1;
      return `${bang}[${text}](${next}${title ?? ''})`;
    },
  );

  out = out.replace(WIKILINK_RE, (match: string, target: string, alias?: string) => {
    const next = rewriteWikilinkTarget(target, ctx);
    if (!next) return match;
    counter.count += 1;
    return `[[${next}${alias ?? ''}]]`;
  });

  return out;
}

/** 行内代码（`` `x` ``）原样保留，只改写其余片段。 */
function rewriteOutsideInlineCode(line: string, transform: (text: string) => string): string {
  return line
    .split(/(`+[^`]*`+)/g)
    .map((part, index) => (index % 2 === 1 ? part : transform(part)))
    .join('');
}

/** 围栏代码块整段跳过，行内再跳过反引号内容。 */
function mapOutsideCode(content: string, transform: (text: string) => string): string {
  const lines = content.split('\n');
  let fenceMarker: string | null = null;
  const out: string[] = [];

  for (const line of lines) {
    const fence = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      const marker = fence[1][0];
      if (fenceMarker === null) {
        fenceMarker = marker;
        out.push(line);
        continue;
      }
      if (marker === fenceMarker) {
        fenceMarker = null;
        out.push(line);
        continue;
      }
    }
    out.push(fenceMarker === null ? rewriteOutsideInlineCode(line, transform) : line);
  }

  return out.join('\n');
}

/**
 * 按一次移动改写的全部引用。返回的 `changes` 为 0 时 `content` 必然是原文引用，
 * 调用方可以据此决定「不标脏、不落盘」。
 */
export function rewriteRelativeReferences(
  content: string,
  options: RewriteOptions,
): RewriteResult {
  const { forward } = prepareMoved(options.moved);
  if (forward.length === 0 || !options.docPathAfter) {
    return { content, changes: 0 };
  }

  const docDirBefore = toPosix(dirname(toPosix(options.docPathBefore)));
  const docDirAfter = toPosix(dirname(toPosix(options.docPathAfter)));
  const ctx: TargetContext = {
    docDirBefore,
    docDirAfter,
    docMoved: !!options.docPathBefore && docDirBefore !== docDirAfter,
    forward,
  };

  const counter = { count: 0 };
  const next = mapOutsideCode(content, (chunk) => rewriteChunk(chunk, ctx, counter));
  return counter.count === 0 ? { content, changes: 0 } : { content: next, changes: counter.count };
}
