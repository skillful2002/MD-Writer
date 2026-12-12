import { describe, expect, it } from 'vitest';

import {
  buildShortcutExportPayload,
  detectShortcutConflicts,
  parseShortcutImport,
  serializeShortcutExport,
  SHORTCUT_EXPORT_VERSION,
} from '../shortcut-io';

const KNOWN_COMMANDS = new Set(['file.save', 'file.saveAs', 'editor.undo', 'editor.redo']);

function isKnownCommand(commandId: string): boolean {
  return KNOWN_COMMANDS.has(commandId);
}

function resolve(
  customShortcuts: Record<string, string>,
  defaults: Record<string, string> = {},
) {
  return Object.entries({ ...defaults, ...customShortcuts }).map(([id, shortcut]) => ({
    id,
    shortcut,
    description: id,
  }));
}

describe('shortcut export payload', () => {
  it('serializes custom shortcuts with a version stamp', () => {
    const payload = buildShortcutExportPayload({ 'file.save': 'Mod-Shift-s' });
    expect(payload.version).toBe(SHORTCUT_EXPORT_VERSION);
    expect(payload.customShortcuts).toEqual({ 'file.save': 'Mod-Shift-s' });
    expect(typeof payload.exportedAt).toBe('string');

    const text = serializeShortcutExport({ 'file.save': 'Mod-Shift-s' });
    expect(() => JSON.parse(text)).not.toThrow();
    expect(JSON.parse(text).customShortcuts).toEqual({ 'file.save': 'Mod-Shift-s' });
  });

  it('does not mutate the source object', () => {
    const source = { 'file.save': 'Mod-Shift-s' };
    buildShortcutExportPayload(source);
    expect(source).toEqual({ 'file.save': 'Mod-Shift-s' });
  });
});

describe('shortcut import parsing', () => {
  it('accepts a full export file', () => {
    const text = serializeShortcutExport({ 'file.save': 'Mod-Shift-s' });
    const result = parseShortcutImport(text, isKnownCommand);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.customShortcuts).toEqual({ 'file.save': 'Mod-Shift-s' });
    }
  });

  it('accepts a bare customShortcuts object for forward compatibility', () => {
    const result = parseShortcutImport('{"editor.undo":"Mod-z"}', isKnownCommand);
    expect(result.ok).toBe(true);
  });

  it('rejects invalid JSON', () => {
    const result = parseShortcutImport('{oops', isKnownCommand);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('JSON');
  });

  it('rejects unknown command ids', () => {
    const result = parseShortcutImport('{"file.nonexistent":"Mod-x"}', isKnownCommand);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('file.nonexistent');
  });

  it('rejects empty or non-string values', () => {
    expect(parseShortcutImport('{"file.save":""}', isKnownCommand).ok).toBe(false);
    expect(parseShortcutImport('{"file.save":42}', isKnownCommand).ok).toBe(false);
    expect(parseShortcutImport('{"file.save":null}', isKnownCommand).ok).toBe(false);
  });

  it('rejects a payload without the customShortcuts object', () => {
    expect(parseShortcutImport('{"version":1}', isKnownCommand).ok).toBe(false);
    expect(parseShortcutImport('[]', isKnownCommand).ok).toBe(false);
    expect(parseShortcutImport('"file.save"', isKnownCommand).ok).toBe(false);
  });
});

describe('shortcut import conflict detection', () => {
  it('passes when incoming keys do not collide with anything', () => {
    const conflicts = detectShortcutConflicts(
      { 'file.save': 'Mod-Shift-s' },
      { 'editor.undo': 'Mod-z' },
      (custom) => resolve(custom, { 'editor.redo': 'Mod-Shift-z' }),
    );
    expect(conflicts).toEqual([]);
  });

  it('detects conflicts between incoming and existing custom values', () => {
    const conflicts = detectShortcutConflicts(
      { 'file.save': 'Mod-Shift-s' },
      { 'editor.undo': 'Mod-Shift-s' },
      (custom) => resolve(custom),
    );
    expect(conflicts).toContain('file.save');
    expect(conflicts).toContain('editor.undo');
  });

  it('detects conflicts between two incoming keys', () => {
    const conflicts = detectShortcutConflicts(
      {},
      { 'editor.undo': 'Mod-z', 'editor.redo': 'Mod-z' },
      (custom) => resolve(custom),
    );
    expect(conflicts).toContain('editor.undo');
    expect(conflicts).toContain('editor.redo');
  });

  it('detects conflicts between incoming and default values', () => {
    const conflicts = detectShortcutConflicts(
      {},
      { 'editor.redo': 'Mod-z' },
      (custom) => resolve(custom, { 'editor.undo': 'Mod-z' }),
    );
    expect(conflicts).toContain('editor.redo');
  });

  it('keeps the incoming value winning over the current custom value', () => {
    const conflicts = detectShortcutConflicts(
      { 'editor.undo': 'Mod-z' },
      { 'editor.undo': 'Mod-y' },
      (custom) => resolve(custom),
    );
    // 同键覆盖不产生新冲突，冲突列表为空
    expect(conflicts).toEqual([]);
  });
});
