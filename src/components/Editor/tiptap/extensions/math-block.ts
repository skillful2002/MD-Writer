/**
 * 数学公式块扩展
 *
 * 支持 $$ ... $$ 块级数学公式。
 * 渲染态：KaTeX 渲染的数学公式
 * 点击：进入 LaTeX 源码编辑模式
 */
import { Node, mergeAttributes } from '@tiptap/vue-3';
import type { Node as PMNode } from '@tiptap/pm/model';
import katex from 'katex';

export const MathBlock = Node.create({
  name: 'mathBlock',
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
    return [{ tag: 'div[data-type="math-block"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      'div',
      mergeAttributes(HTMLAttributes, { 'data-type': 'math-block', class: 'mk-math-block' }),
      0,
    ];
  },

  addNodeView() {
    return ({ node, getPos, editor }) => {
      // 外层容器
      const dom = document.createElement('div');
      dom.className = 'mk-math-block';

      // 渲染区域
      const renderDiv = document.createElement('div');
      renderDiv.className = 'mk-math-render';
      dom.appendChild(renderDiv);

      // 编辑区域（textarea）
      const editDiv = document.createElement('div');
      editDiv.className = 'mk-math-edit';
      editDiv.style.display = 'none';

      const textarea = document.createElement('textarea');
      textarea.className = 'mk-math-textarea';
      textarea.placeholder = '输入 LaTeX 公式...';

      // 编辑工具栏：全选 / 复制 / 清空
      const toolbar = document.createElement('div');
      toolbar.className = 'mk-math-edit-toolbar';

      const selectAllBtn = document.createElement('button');
      selectAllBtn.type = 'button';
      selectAllBtn.className = 'mk-math-edit-btn';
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
      copyBtn.className = 'mk-math-edit-btn';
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
      clearBtn.className = 'mk-math-edit-btn';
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
      deleteBtn.className = 'mk-math-edit-btn mk-math-edit-btn-danger';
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

      // 高度跟随内容行数自动伸缩
      function autoResize() {
        textarea.style.height = 'auto';
        const h = Math.max(80, textarea.scrollHeight);
        textarea.style.height = `${h}px`;
      }

      function renderKatex(latex: string) {
        renderDiv.replaceChildren();
        if (!latex.trim()) {
          const placeholder = document.createElement('span');
          placeholder.className = 'mk-math-placeholder';
          placeholder.textContent = '点击输入数学公式';
          renderDiv.appendChild(placeholder);
          return;
        }
        try {
          renderDiv.innerHTML = katex.renderToString(latex, {
            displayMode: true,
            throwOnError: false,
            trust: false,
          });
        } catch {
          const error = document.createElement('span');
          error.className = 'mk-math-error';
          error.textContent = latex;
          renderDiv.appendChild(error);
        }
      }

      function enterEdit() {
        if (isEditing) return;
        isEditing = true;
        const latex = node.textContent;
        textarea.value = latex;
        renderDiv.style.display = 'none';
        editDiv.style.display = 'block';
        autoResize();
        textarea.focus();
        textarea.selectionStart = textarea.selectionEnd = textarea.value.length;
      }

      function exitEdit() {
        if (!isEditing) return;
        isEditing = false;
        const newLatex = textarea.value;
        editDiv.style.display = 'none';
        renderDiv.style.display = 'block';

        // 更新节点内容
        if (typeof getPos === 'function') {
          const pos = getPos();
          if (pos != null) {
            const tr = editor.view.state.tr;
            const nodeSize = node.nodeSize;
            const from = pos + 1; // 跳过节点开始
            const to = pos + nodeSize - 1; // 节点结束前

            if (newLatex) {
              tr.replaceWith(from, to, editor.view.state.schema.text(newLatex));
            } else {
              tr.delete(from, to);
            }
            editor.view.dispatch(tr);
          }
        }

        renderKatex(newLatex);
      }

      // 点击渲染区进入编辑
      renderDiv.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        enterEdit();
      });

      // 失焦退出编辑
      textarea.addEventListener('blur', () => {
        exitEdit();
      });

      // Escape 退出编辑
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
      renderKatex(node.textContent);

      return {
        dom,
        // 不让 ProseMirror 管理内容区域
        contentDOM: undefined,
        update(updatedNode: PMNode) {
          if (updatedNode.type.name !== 'mathBlock') return false;
          node = updatedNode;
          if (!isEditing) {
            renderKatex(node.textContent);
          }
          return true;
        },
        stopEvent(event: Event) {
          // 在编辑模式下，拦截所有事件
          if (isEditing) return true;
          return event.type === 'mousedown' || event.type === 'click';
        },
        ignoreMutation() {
          return true;
        },
        destroy() {},
      };
    };
  },
});
