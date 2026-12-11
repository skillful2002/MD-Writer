/**
 * Mermaid 图表扩展
 *
 * 支持 ```mermaid ... ``` 代码块自动识别为 Mermaid 图表。
 * 渲染态：Mermaid SVG 图表
 * 点击：进入源码编辑模式
 */
import { Node, mergeAttributes } from '@tiptap/vue-3';
import type { Node as PMNode } from '@tiptap/pm/model';

// 异步加载 mermaid
let mermaidPromise: Promise<typeof import('mermaid')> | null = null;
function getMermaid() {
  if (!mermaidPromise) {
    mermaidPromise = import('mermaid').then((mod) => {
      mod.default.initialize({
        startOnLoad: false,
        theme: document.documentElement.classList.contains('dark') ? 'dark' : 'default',
        securityLevel: 'strict',
      });
      return mod;
    });
  }
  return mermaidPromise;
}

let mermaidCounter = 0;

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export const MermaidBlock = Node.create({
  name: 'mermaidBlock',
  group: 'block',
  content: 'text*',
  marks: '',
  code: true,
  defining: true,
  isolating: true,

  addAttributes() {
    return {};
  },

  parseHTML() {
    return [{ tag: 'div[data-type="mermaid-block"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      'div',
      mergeAttributes(HTMLAttributes, { 'data-type': 'mermaid-block', class: 'mk-mermaid-block' }),
      0,
    ];
  },

  addNodeView() {
    return ({ node, getPos, editor }) => {
      const dom = document.createElement('div');
      dom.className = 'mk-mermaid-block';

      // 头部标识
      const badge = document.createElement('div');
      badge.className = 'mk-mermaid-badge';
      badge.textContent = 'mermaid';
      dom.appendChild(badge);

      // 渲染区域
      const renderDiv = document.createElement('div');
      renderDiv.className = 'mk-mermaid-render';
      dom.appendChild(renderDiv);

      // 编辑区域
      const editDiv = document.createElement('div');
      editDiv.className = 'mk-mermaid-edit';
      editDiv.style.display = 'none';

      const textarea = document.createElement('textarea');
      textarea.className = 'mk-mermaid-textarea';
      textarea.placeholder = '输入 Mermaid 图表语法...';

      // 编辑工具栏：全选 / 复制 / 清空
      const toolbar = document.createElement('div');
      toolbar.className = 'mk-mermaid-edit-toolbar';

      const selectAllBtn = document.createElement('button');
      selectAllBtn.type = 'button';
      selectAllBtn.className = 'mk-mermaid-edit-btn';
      selectAllBtn.textContent = '全选';
      // mousedown 阻止默认，避免点击按钮时 textarea 失焦退出编辑
      selectAllBtn.addEventListener('mousedown', (e) => e.preventDefault());
      selectAllBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        textarea.select();
        textarea.focus();
      });

      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'mk-mermaid-edit-btn';
      copyBtn.textContent = '复制';
      copyBtn.addEventListener('mousedown', (e) => e.preventDefault());
      copyBtn.addEventListener('click', async (e) => {
        e.preventDefault();
        e.stopPropagation();
        const text = textarea.value.substring(textarea.selectionStart, textarea.selectionEnd);
        if (text) {
          await navigator.clipboard.writeText(text);
        }
        textarea.focus();
      });

      const clearBtn = document.createElement('button');
      clearBtn.type = 'button';
      clearBtn.className = 'mk-mermaid-edit-btn';
      clearBtn.textContent = '清空';
      clearBtn.addEventListener('mousedown', (e) => e.preventDefault());
      clearBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        textarea.value = '';
        autoResize();
        textarea.focus();
      });

      const deleteBtn = document.createElement('button');
      deleteBtn.type = 'button';
      deleteBtn.className = 'mk-mermaid-edit-btn mk-mermaid-edit-btn-danger';
      deleteBtn.textContent = '删除';
      deleteBtn.addEventListener('mousedown', (e) => e.preventDefault());
      deleteBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (typeof getPos === 'function') {
          const pos = getPos();
          if (pos != null) {
            const tr = editor.view.state.tr;
            const nodeSize = node.nodeSize;
            tr.delete(pos, pos + nodeSize);
            editor.view.dispatch(tr);
            editor.commands.focus();
          }
        }
      });

      toolbar.append(selectAllBtn, copyBtn, clearBtn, deleteBtn);
      editDiv.append(toolbar, textarea);
      dom.appendChild(editDiv);

      let isEditing = false;
      let renderVersion = 0;
      let destroyed = false;

      // 高度跟随内容行数自动伸缩
      function autoResize() {
        textarea.style.height = 'auto';
        const h = Math.max(120, textarea.scrollHeight);
        textarea.style.height = `${h}px`;
      }

      async function renderMermaid(source: string) {
        const version = ++renderVersion;
        renderDiv.replaceChildren();
        if (!source.trim()) {
          const placeholder = document.createElement('span');
          placeholder.className = 'mk-mermaid-placeholder';
          placeholder.textContent = '点击输入 Mermaid 图表';
          renderDiv.appendChild(placeholder);
          return;
        }
        try {
          const mermaid = await getMermaid();
          const id = `mermaid-${++mermaidCounter}`;
          const { svg } = await mermaid.default.render(id, source);
          if (destroyed || version !== renderVersion) {
            return;
          }
          renderDiv.innerHTML = svg;
        } catch (err: unknown) {
          if (destroyed || version !== renderVersion) {
            return;
          }
          const error = document.createElement('span');
          error.className = 'mk-mermaid-error';
          error.textContent = `图表语法错误: ${getErrorMessage(err)}`;
          renderDiv.appendChild(error);
        }
      }

      function enterEdit() {
        if (isEditing) return;
        isEditing = true;
        textarea.value = node.textContent;
        renderDiv.style.display = 'none';
        badge.style.display = 'none';
        editDiv.style.display = 'block';
        autoResize();
        textarea.focus();
      }

      function exitEdit() {
        if (!isEditing) return;
        isEditing = false;
        const newSource = textarea.value;
        editDiv.style.display = 'none';
        renderDiv.style.display = 'block';
        badge.style.display = 'block';

        if (typeof getPos === 'function') {
          const pos = getPos();
          if (pos != null) {
            const tr = editor.view.state.tr;
            const nodeSize = node.nodeSize;
            const from = pos + 1;
            const to = pos + nodeSize - 1;

            if (newSource) {
              tr.replaceWith(from, to, editor.view.state.schema.text(newSource));
            } else {
              tr.delete(from, to);
            }
            editor.view.dispatch(tr);
          }
        }

        renderMermaid(newSource);
      }

      renderDiv.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        enterEdit();
      });

      badge.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        enterEdit();
      });

      textarea.addEventListener('blur', () => {
        exitEdit();
      });

      textarea.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          exitEdit();
          editor.commands.focus();
          return;
        }
        // Ctrl/Cmd+A 全选（保证不被全局快捷键拦截，选中后可直接 Cmd+X 剪切）
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
          e.preventDefault();
          textarea.select();
        }
      });

      textarea.addEventListener('input', () => {
        autoResize();
      });

      // 初始渲染
      renderMermaid(node.textContent);

      return {
        dom,
        contentDOM: undefined,
        update(updatedNode: PMNode) {
          if (updatedNode.type.name !== 'mermaidBlock') return false;
          node = updatedNode;
          if (!isEditing) {
            renderMermaid(node.textContent);
          }
          return true;
        },
        stopEvent(event: Event) {
          if (isEditing) return true;
          return event.type === 'mousedown' || event.type === 'click';
        },
        ignoreMutation() {
          return true;
        },
        destroy() {
          destroyed = true;
          renderVersion += 1;
        },
      };
    };
  },
});
