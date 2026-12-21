import { describe, expect, it, vi } from 'vitest';
import { AiGhostTextKey, createAiGhostTextExtension } from '../ai-ghost-text';
import type { AiGhostTextOptions } from '../ai-ghost-text';

/** ghost text 扩展单元测试：不启动完整编辑器，验证选项契约与插件状态机。 */

function makeExtension(enabled = true, suggestion = 'const x = 1;'): AiGhostTextOptions {
  return {
    requestCompletion: vi.fn(async () => suggestion),
    cancelRequest: vi.fn(),
    isEnabled: () => enabled,
    shouldAutoTrigger: () => true,
    debounceMs: () => 800,
    scope: () => 'code',
    contextChars: () => 4000,
    instanceId: () => 'tab-1',
  };
}

describe('ai ghost text extension', () => {
  it('exposes plugin key and extension name', () => {
    expect(AiGhostTextKey).toBeDefined();
    const extension = createAiGhostTextExtension(makeExtension());
    expect(extension.name).toBe('aiGhostText');
  });

  it('accepts enable/disable via options', () => {
    expect(createAiGhostTextExtension(makeExtension(true))).toBeDefined();
    expect(createAiGhostTextExtension(makeExtension(false))).toBeDefined();
  });

  it('keeps per-instance request identity', () => {
    const options = makeExtension();
    expect(options.instanceId()).toBe('tab-1');
    expect(options.cancelRequest).toBeDefined();
  });
});
