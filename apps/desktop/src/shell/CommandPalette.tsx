/**
 * 命令面板（`Mod+K`，T9d 第一批）。
 *
 * ## 这个组件里**没有判断**
 *
 * 清单、过滤、排序、面板开着时哪些快捷键让路 —— 全都在 `shell/commands.ts` 里；
 * 选中项的夹取与移动在 `shell/selection.ts` 里（T9d 第二批起它与查找栏共用）；
 * "打开时记下焦点、关闭时还回去"在 `shell/focus.ts` 里（P1-02 起五处浮层共用）。
 * 三处都是纯数据、裸 Node 可测。本文件只做四件事：
 * 把 `filterCommands(query)` 的结果画出来、把键位事件转成那几个纯函数、
 * 把选中项交回去执行、把焦点的那两次调用接上。
 *
 * 这不是洁癖：本仓**没有** `.test.tsx`、也不引 jsdom（`docs/04` §1.1 偏离 1），
 * 所以写在这里的判断**只能靠真机按**。留在组件里的每一行 `if`，都是一条
 * 没有机器判据的规则。
 *
 * ## 无障碍：`combobox` + `listbox` 那一套，而不是自己造
 *
 * 输入框是 `role="combobox"`、列表是 `role="listbox"`、每一项是 `role="option"`，
 * 而"当前选中哪一项"用 `aria-activedescendant` 指过去 —— 焦点**始终留在输入框上**，
 * 所以用户打字不会因为列表被选中而断掉。
 *
 * 选中态**只由 `aria-selected` 表达**（样式从同一个事实派生，`app.css` 里那条
 * `[aria-selected='true']`）。另造一个 `.is-active` 类名的症状是"类名说选中、
 * 无障碍说没选中"，而两者都各自看着对。
 *
 * ## 键处理挂在输入框上，不再装一个 `window` 监听
 *
 * 打开即聚焦，所以输入框是唯一会收到按键的地方。挂在这里比再装一个全局监听
 * 少一条"谁先跑"的不确定性（`App.tsx` 那个全局处理器仍然在跑，见下面那条）。
 *
 * ⚠️ 但**全局处理器不会因为面板开着就自动停下** —— 它认的是"命令键 + 字母"、
 * 不认焦点在哪。让路那件事由 `App.tsx` 读 `shortcutWhilePaletteOpen` 决定，
 * 不在这里拦。
 *
 * ## 空结果显示一行话，而不是一片空白
 *
 * "打了字但一条都没匹配"与"面板坏了"在界面上长得一样（都是空的）。
 * 这一行字就是分界。
 */

import { useEffect, useMemo, useRef, useState } from 'react';

import { currentPlatform, type ShortcutName } from '../app/accelerator.ts';
import { useAppStore } from '../app/store.ts';
import { useTrials } from '../app/trials.ts';
import { commandHint, filterCommands } from './commands.ts';
import { activeElementOf, focusStack, restoreFocus } from './focus.ts';
import { highlightSegments } from './fuzzy.ts';
import { clampSelection, moveSelection } from './selection.ts';

import { MESSAGE_KEYS } from '@markdownbuddy/md-render';
import { useT } from '../locales/useT.ts';
interface CommandPaletteProps {
  readonly open: boolean;
  readonly onClose: () => void;
  /** 执行一条命令。**必须是 `App.tsx` 里键盘走的那同一条路**（见 `commands.ts` 头注）。 */
  readonly onRun: (command: ShortcutName) => void;
}

/** 列表容器与每一项的 id 前缀 —— `aria-activedescendant` 要指着它们。 */
const LIST_ID = 'app-palette-list';
const ITEM_ID_PREFIX = 'app-palette-item-';

export function CommandPalette({ open, onClose, onRun }: CommandPaletteProps) {
  const t = useT();
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  // 每次打开都从干净状态开始。上一次的查询留着的话，用户看到的是一份
  // **被上次搜索过滤过的**清单 —— 而他会以为命令不见了。
  useEffect(() => {
    if (open) {
      // ⚠️ **先记下"是谁打开的"，再聚焦**。反过来的话记下的是面板自己的输入框
      // （见 `focus.ts` 规则①）—— 关面板时"还焦点"还给一个**刚被卸载**的输入框，
      // 于是焦点悄悄丢到 `<body>`，而屏幕上一切正常。
      focusStack.capture('palette', activeElementOf(globalThis.document));
      setQuery('');
      setSelected(0);
      // 打开就聚焦：面板的全部价值在于"按下 `Mod+K` 之后直接打字"。
      inputRef.current?.focus();
      return;
    }
    // 关掉时还焦点。`dismiss` 交回 `null` 有两种情形（没开过 / 不是栈顶），
    // 两者的动作相同：什么都不做（`focus.ts` 规则②）。
    restoreFocus(focusStack.dismiss('palette'));
  }, [open]);

  const platform = currentPlatform();
  const file = useAppStore(state => !!state.document);
  const language = useAppStore(state => state.preferences.language);
  const editing = useAppStore(state => state.preferences.mode !== 'read');
  const trial = useTrials(state => !!state.drafts[language]?.dirty);
  const hits = useMemo(() => filterCommands(query, { file, editing, trial }), [query, file, editing, trial, language]);

  // ⚠️ `selected` 可能是**上一份更长的清单**留下的值（用户又打了一个字，
  // 结果从 8 条变成 2 条）。渲染与判定一律用夹取后的它 —— 而不是去维护
  // "列表一变就把选中项改一遍"（那是两处状态必须同时改对）。
  const active = clampSelection(selected, hits.length);
  const activeId = hits.length === 0 ? undefined : `${ITEM_ID_PREFIX}${String(active)}`;

  if (!open) {
    return null;
  }

  const run = (index: number): void => {
    const hit = hits[index];
    // 空清单上回车什么都不做（`clampSelection` 保证 `index` 不会是负数，
    // 但清单为空时它就是 0 —— 那不是一个可选项）。
    if (hit === undefined) {
      return;
    }
    onRun(hit.command.id);
  };

  return (
    /* 遮罩点击关闭。用 `mousedown` 而不是 `click`：在面板里选文字、松开时
       鼠标落到遮罩上也会触发 `click`，那会把面板关掉 —— 用户只是想复制一段字。 */
    <div className="app-palette-backdrop" onMouseDown={onClose}>
      {/* 面板内部的按下不许冒到遮罩上（否则点一下输入框就把面板关了）。 */}
      <div
        className="app-palette"
        role="dialog"
        aria-modal="true"
        aria-label={t(MESSAGE_KEYS.paletteTitle)}
        onMouseDown={(event) => {
          event.stopPropagation();
        }}
      >
        <input
          ref={inputRef}
          className="app-palette-input"
          type="text"
          role="combobox"
          aria-expanded="true"
          aria-controls={LIST_ID}
          aria-activedescendant={activeId}
          aria-label={t(MESSAGE_KEYS.paletteSearch)}
          placeholder={t(MESSAGE_KEYS.paletteSearchPlaceholder)}
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
            if (event.key === 'Escape') {
              event.preventDefault();
              onClose();
              return;
            }
            if (event.key === 'ArrowDown') {
              event.preventDefault();
              setSelected(moveSelection(selected, 1, hits.length));
              return;
            }
            if (event.key === 'ArrowUp') {
              event.preventDefault();
              setSelected(moveSelection(selected, -1, hits.length));
              return;
            }
            if (event.key === 'Enter') {
              event.preventDefault();
              run(active);
            }
          }}
        />

        {hits.length === 0 ? (
          /* 在 `listbox` 里放一个非 `option` 的 `<li>` 是无障碍上的错 —— 所以
             这一行在列表**外面**。 */
          <p className="app-palette-empty">{t(MESSAGE_KEYS.paletteEmpty)}</p>
        ) : (
          <ul className="app-palette-list" id={LIST_ID} role="listbox" aria-label={t(MESSAGE_KEYS.paletteList)}>
            {hits.map((hit, index) => (
              <li
                key={hit.command.id}
                id={`${ITEM_ID_PREFIX}${String(index)}`}
                className="app-palette-item"
                role="option"
                aria-selected={index === active}
                // 鼠标划过就选中（与方向键同一件事）。`setSelected` 收到相同值时
                // React 直接跳过重渲染，所以这里不用自己判"变没变"。
                onMouseMove={() => {
                  setSelected(index);
                }}
                onClick={() => {
                  run(index);
                }}
              >
                <span className="app-palette-title">
                  {highlightSegments(t(hit.command.titleKey), hit.match.positions).map(
                    (segment, at) => (
                      /* 段是"命中 / 未命中"交替的静态列表，用下标当 key 是安全的。 */
                      <span
                        key={at}
                        className={segment.hit ? 'app-palette-hit' : undefined}
                      >
                        {segment.text}
                      </span>
                    ),
                  )}
                </span>
                <span className="app-palette-hint">{commandHint(hit.command.id, platform)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
