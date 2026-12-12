/**
 * 跨平台路径工具（仅处理正斜杠与反斜杠，不依赖 Node 运行时）。
 */

/** 返回路径的目录部分。无分隔符时返回空字符串（表示当前/根目录）。 */
export function dirname(path: string): string {
  const idx = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return idx <= 0 ? '' : path.slice(0, idx);
}

/** 返回路径的最后一段（文件名/目录名）。 */
export function basename(path: string): string {
  const idx = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return idx === -1 ? path : path.slice(idx + 1);
}

/** 是否为绝对路径：POSIX 根、Windows 盘符、UNC 共享路径。 */
export function isAbsolutePath(path: string): boolean {
  const trimmed = path.trim();
  if (!trimmed) return false;
  return (
    trimmed.startsWith('/') ||
    trimmed.startsWith('\\\\') ||
    /^[A-Za-z]:[\\/]/.test(trimmed)
  );
}

function splitSegments(value: string): string[] {
  return value.replace(/\\/g, '/').split('/').filter(Boolean);
}

/**
 * 把 target 解析为基于 baseDir 的绝对路径。
 *
 * 用于 wikilink 的路径型 target（`./notes/a.md` / `../x.md` / `sub/a.md`）：
 * 编辑区里存的永远是相对文档目录的写法，点开时再拼成绝对路径。
 *
 * - 绝对路径（POSIX 根 / 盘符 / UNC）原样返回，不做任何改写；
 * - 分隔符统一为正斜杠（Windows 的 std fs 同样接受）；
 * - `..` 越过根时停在根，不产生负数层级。
 */
export function resolveFrom(baseDir: string, target: string): string {
  const trimmed = target.trim();
  if (!trimmed) return '';
  if (isAbsolutePath(trimmed)) return trimmed;

  const baseSegments = splitSegments(baseDir);
  const driveMatch = baseSegments.length > 0 && /^[A-Za-z]:$/.test(baseSegments[0]);
  const drive = driveMatch ? baseSegments[0] : null;
  const parts = driveMatch ? baseSegments.slice(1) : baseSegments;

  for (const segment of splitSegments(trimmed)) {
    if (segment === '.') continue;
    if (segment === '..') {
      if (parts.length > 0) parts.pop();
      continue;
    }
    parts.push(segment);
  }

  const joined = parts.join('/');
  if (drive) return joined ? `${drive}/${joined}` : `${drive}/`;
  return baseDir.trimStart().startsWith('/') ? `/${joined}` : joined;
}

/**
 * 计算从 baseDir 到 target 的相对路径（跨盘符 / 跨根时退回 target 绝对路径）。
 *
 * 与 `resolveFrom()` 互为逆运算：文档里写相对路径、解析时拼绝对路径、
 * 搬动文件后重新算相对路径，三条链路共用同一套分隔符口径（统一输出正斜杠）。
 */
export function relativePathFrom(baseDir: string, target: string): string {
  const split = (value: string) => value.replace(/\\/g, '/').split('/').filter(Boolean);
  const base = split(baseDir);
  const targetParts = split(target);

  if (base[0]?.toLowerCase() !== targetParts[0]?.toLowerCase()) {
    return target;
  }

  let shared = 0;
  while (
    shared < base.length &&
    shared < targetParts.length &&
    base[shared].toLowerCase() === targetParts[shared].toLowerCase()
  ) {
    shared += 1;
  }

  const up = base.length - shared;
  const relative = [...Array<string>(up).fill('..'), ...targetParts.slice(shared)];
  return relative.join('/');
}
