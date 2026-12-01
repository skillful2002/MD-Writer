import { describe, expect, it } from 'vitest';
import { BUBBLE_MENU_AI_COMMANDS } from '../editor-commands';
import { getCommand, isAiCommand } from '../../../../commands/registry';

describe('BUBBLE_MENU_AI_COMMANDS', () => {
  it('only references registered ai.* commands', () => {
    expect(BUBBLE_MENU_AI_COMMANDS.length).toBeGreaterThan(0);
    for (const item of BUBBLE_MENU_AI_COMMANDS) {
      const command = getCommand(item.id);
      expect(command, `${item.id} 应在 registry 中注册`).toBeDefined();
      expect(command?.group).toBe('ai');
      // 悬浮菜单里的都是选区类功能，必须能被 AI 编排识别。
      expect(isAiCommand(item.id)).toBe(true);
    }
  });

  it('puts 解析 (ai.understand) first as the primary entry', () => {
    expect(BUBBLE_MENU_AI_COMMANDS[0].id).toBe('ai.understand');
    expect(BUBBLE_MENU_AI_COMMANDS[0].title).toBe('AI 解析');
  });

  it('keeps ids unique and each entry has title/icon/description', () => {
    const ids = BUBBLE_MENU_AI_COMMANDS.map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const item of BUBBLE_MENU_AI_COMMANDS) {
      expect(item.title.trim()).not.toBe('');
      expect(item.icon.trim()).not.toBe('');
      expect(item.description.trim()).not.toBe('');
    }
  });
});
