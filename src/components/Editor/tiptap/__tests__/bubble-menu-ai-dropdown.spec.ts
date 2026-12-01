// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, ref } from 'vue';
import { createPinia, setActivePinia, type Pinia } from 'pinia';
import { DEFAULT_AI_GLOBAL_CONFIG } from '../../../../stores/ai-defaults';
import type { AiConfigFile, AiProviderConfig } from '../../../../services/tauri/ai';

vi.mock('../../../../services/tauri/ai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../services/tauri/ai')>();
  return {
    ...actual,
    readAiConfig: vi.fn(),
    aiListProviderPresets: vi.fn().mockResolvedValue([]),
  };
});

function makeConfig(providers: AiProviderConfig[], enabled = true): AiConfigFile {
  return {
    configVersion: 1,
    global: { ...DEFAULT_AI_GLOBAL_CONFIG, enabled },
    providers,
  };
}

function provider(patch: Partial<AiProviderConfig> = {}): AiProviderConfig {
  return {
    id: 'p1',
    presetId: 'ollama',
    name: 'Ollama',
    baseUrl: 'http://localhost:11434',
    enabled: true,
    defaultModelId: 'llama3',
    advanced: {},
    ...patch,
  } as AiProviderConfig;
}

/** 挂载真实 BubbleMenu，返回容器与暴露的 update()。 */
async function mountBubbleMenu(pinia: Pinia, onAiAction = vi.fn()) {
  const { default: BubbleMenu } = await import('../../views/BubbleMenu.vue');

  let update: ((...args: unknown[]) => void) | null = null;
  const Host = defineComponent({
    setup() {
      const menuRef = ref<{ update: (...args: unknown[]) => void } | null>(null);
      return () =>
        h(
          'div',
          {},
          h(BubbleMenu, {
            ref: (inst: unknown) => {
              menuRef.value = inst as { update: (...args: unknown[]) => void };
              update = menuRef.value?.update ?? null;
            },
            editor: null,
            onAction: vi.fn(),
            onAiAction,
          }),
        );
    },
  });

  const host = document.createElement('div');
  document.body.appendChild(host);
  const app = createApp(Host);
  app.use(pinia);
  app.mount(host);
  await nextTick();

  return {
    host,
    onAiAction,
    /** 显示工具条（inTable 标志复用为「是否有选区」的占位，仅驱动显隐）。 */
    show: () => {
      update?.(true, 10, 10, {}, undefined, false);
    },
    unmount: () => {
      app.unmount();
      host.remove();
    },
  };
}

function trigger(host: HTMLElement): HTMLButtonElement {
  return host.querySelector('.bubble-menu-ai-trigger') as HTMLButtonElement;
}

describe('BubbleMenu AI dropdown gating', () => {
  let pinia: Pinia;

  beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
    document.body.innerHTML = '';
  });

  it('disables the AI trigger when no provider is configured', async () => {
    const { useAiConfigStore } = await import('../../../../stores/aiConfig');
    const store = useAiConfigStore();
    store.config = makeConfig([]);
    store.isLoaded = true;

    const menu = await mountBubbleMenu(pinia);
    menu.show();
    await nextTick();

    const button = trigger(menu.host);
    expect(button).toBeTruthy();
    expect(button.disabled).toBe(true);
    expect(button.getAttribute('title')).toContain('未配置');
    menu.unmount();
  });

  it('disables the AI trigger when the global switch is off', async () => {
    const { useAiConfigStore } = await import('../../../../stores/aiConfig');
    const store = useAiConfigStore();
    store.config = makeConfig([provider()], false);
    store.isLoaded = true;

    const menu = await mountBubbleMenu(pinia);
    menu.show();
    await nextTick();

    const button = trigger(menu.host);
    expect(button.disabled).toBe(true);
    expect(button.getAttribute('title')).toContain('关闭');
    menu.unmount();
  });

  it('disables the AI trigger when the provider has no default model', async () => {
    const { useAiConfigStore } = await import('../../../../stores/aiConfig');
    const store = useAiConfigStore();
    store.config = makeConfig([provider({ defaultModelId: undefined })]);
    store.isLoaded = true;

    const menu = await mountBubbleMenu(pinia);
    menu.show();
    await nextTick();

    expect(trigger(menu.host).disabled).toBe(true);
    menu.unmount();
  });

  it('opens the dropdown and dispatches the chosen AI command when usable', async () => {
    const { useAiConfigStore } = await import('../../../../stores/aiConfig');
    const store = useAiConfigStore();
    store.config = makeConfig([provider()]);
    store.isLoaded = true;

    const menu = await mountBubbleMenu(pinia);
    menu.show();
    await nextTick();

    const button = trigger(menu.host);
    expect(button.disabled).toBe(false);

    button.click();
    await nextTick();

    const items = menu.host.querySelectorAll('.bubble-menu-ai-item');
    expect(items.length).toBe(3);
    expect(items[0].textContent).toContain('AI 解析');

    (items[0] as HTMLButtonElement).click();
    await nextTick();

    expect(menu.onAiAction).toHaveBeenCalledWith('ai.understand');
    // 选择后下拉收起。
    expect(menu.host.querySelector('.bubble-menu-ai-dropdown')).toBeNull();
    menu.unmount();
  });
});
