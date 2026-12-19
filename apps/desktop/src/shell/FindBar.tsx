import { formatCount } from '../app/format.ts';
/**
 * 文档内查找栏（`Mod+F`，T9d 第二批）。
 *
 * ## 这个组件里**没有判断**
 *
 * 匹配、上限、截断、摘录、计数文案 —— 全在 `shell/find.ts` 里（纯数据、裸
 * Node 可测）；选中项的夹取与移动在 `shell/selection.ts` 里；结果从哪儿取在
 * `store.ts` 的 `findResultsOf` 里。本文件只做三件事：把结果画出来、
 * 把键位与点击转成那几个函数、在打开时把焦点交给输入框。
 *
 * 这不是洁癖：本仓**没有** `.test.tsx`、也不引 jsdom（`docs/04` §1.1 偏离 1），
 * 所以写在这里的判断**只能靠真机按**。留在组件里的每一行 `if`，都是一条
 * 没有机器判据的规则。
 *
 * ## 它只在**阅读态**挂载（由 `App.tsx` 决定）
 *
 * 编辑 / 源码态的查找由 `@codemirror/search` 提供。两条路径共享 `Mod+F`，
 * 但各自保留当前命中状态：本栏按渲染块定位并画正文高亮，CodeMirror 面板按
 * 编辑器文档选区定位。这样切档不会把一套坐标误读成另一套。
 *
 * ## 焦点：打开时给，`Mod+F` 再按一次也给
 *
 * 第二半靠 `store.findFocusRequest`（一个每按一次就 +1 的序号）—— 栏已经开着时
 * `findOpen` 不会变化，没有那个序号的话"再按一次 `Mod+F`"就是**按了没反应**。
 *
 * ⚠️ 副作用：切档离开阅读态再切回来时，栏会重新挂载、于是焦点又落进输入框。
 * 接受它 —— 栏开着就说明它在等输入，而焦点看得见（光标在那儿）。
 *
 * **关闭时**（Esc / ×）把焦点还给**打开它的那个元素** —— 走 `shell/focus.ts`，
 * 五处浮层同一个实现（P1-02 起；在那之前本栏一份都没有，关掉就是丢焦点）。
 *
 * ⚠️ **卸载不算关闭**：本栏只在阅读态挂载，而切档**不会**关掉 `findOpen`
 * ⇒"栏开着时切到编辑态"会让组件卸载而那一层留在栈上。**接受它** ——
 * 想弹掉它就得写一句卸载清理，而那句在 `StrictMode` 下会把 opener 记成
 * 栏自己的输入框（`focus.ts` 头注第 3 条有完整推演）。那一段同时解释了
 * 为什么这里**没有**一个 `abandon`。
 *
 * ## 结果列表与「当前这一处」
 *
 * 列表里那一行的文字是**摘录**（命中前后各留几个字，两头裁掉时画省略号），
 * 命中那几个字用 `highlightSegments` 切段高亮 —— 与命令面板同一套切段器，
 * 所以代理对那一条只在 `fuzzy.ts` 里钉一次。
 *
 * ⚠️ 「当前是哪一处」由 `aria-selected` 表达（与命令面板、三态切换器同一条
 * 纪律）：另造一个类名的症状是"类名说选中、无障碍说没选中"，而两者各自看着都对。
 */

import { useEffect, useMemo, useRef, useState } from 'react';

import { findResultsOf, useAppStore } from '../app/store.ts';
import { FIND_LIMIT, findCountLabel, rangePositions, snippetAround } from './find.ts';
import { activeElementOf, focusStack, restoreFocus } from './focus.ts';
import { highlightSegments } from './fuzzy.ts';
import { IconChevronDown, IconChevronUp, IconClose } from './icons.tsx';
import { clampSelection } from './selection.ts';

import { MESSAGE_KEYS } from '@markdownbuddy/md-render';
import { useT } from '../locales/useT.ts';
/** 列表容器与每一项的 id 前缀 —— `aria-activedescendant` 要指着它们。 */
const LIST_ID = 'app-find-list';
const ITEM_ID_PREFIX = 'app-find-item-';

export function FindBar() {
  const t = useT();
  const findOpen = useAppStore((state) => state.findOpen);
  const findQuery = useAppStore((state) => state.findQuery);
  const findIndex = useAppStore((state) => state.findIndex);
  const findFocusRequest = useAppStore((state) => state.findFocusRequest);
  // ⚠️ 取的是**数组本身**（不是 `rendered`）：它只在重新解析时换引用，所以下面
  // 那个 `useMemo` 不会每帧重算 —— 而"每敲一个字把整篇正文扫一遍"是大文档上
  // 唯一值得躲的那件事。
  const blockTexts = useAppStore((state) => state.rendered?.blockTexts ?? null);

  const setFindQuery = useAppStore((state) => state.setFindQuery);
  const stepFind = useAppStore((state) => state.stepFind);
  const selectFind = useAppStore((state) => state.selectFind);
  const closeFind = useAppStore((state) => state.closeFind);

  const inputRef = useRef<HTMLInputElement>(null);

  const finding = useAppStore(state => state.finding);
  const [composition, setComposition] = useState<string | null>(null);
  const results = useMemo(() => finding || !findOpen ? findResultsOf('', null) : findResultsOf(findQuery, blockTexts),
    [findQuery, blockTexts, finding, findOpen]);

  // ⚠️ `findIndex` 可能是**上一份更长的结果表**留下的值（用户又打了一个字，
  // 命中从 30 处变成 2 处）。渲染与判定一律用夹取后的它 —— 而不是去维护
  // "结果一变就把当前处改一遍"（那是两处状态必须同时改对）。
  const active = clampSelection(findIndex, results.hits.length);
  const activeId = results.hits.length === 0 ? undefined : `${ITEM_ID_PREFIX}${String(active)}`;

  // 打开（或再按一次 `Mod+F`）就把焦点交给输入框，并**全选**已输入的词 ——
  // 于是接着打字是"换一个词找"，而不是"在原词后面接着打"（浏览器也是这个行为）。
  //
  // ⚠️ 这个效果的依赖里有 `findFocusRequest`（"再按一次 `Mod+F`"那个序号），
  // 所以**每按一次都会重跑**。上面那句 `capture` 对同一层幂等正是它成立的前提 ——
  // 反了（或不做幂等）的话第二遍记下的是**栏自己的输入框**，关栏时"还焦点"
  // 还给一个刚被卸载的元素，于是焦点悄悄丢到 `<body>`（`focus.ts` 规则①）。
  useEffect(() => {
    if (findOpen) {
      focusStack.capture('find', activeElementOf(globalThis.document));
      inputRef.current?.focus();
      inputRef.current?.select();
      return;
    }
    // 关栏（Esc / ×）时把焦点还给"打开它的那个元素"。
    // `dismiss` 交回 `null` 有两种情形（没开过 / 不是栈顶），动作相同：什么都不做。
    restoreFocus(focusStack.dismiss('find'));
  }, [findOpen, findFocusRequest]);

  /**
   * 把**当前那一处**在列表里滚进可视区。
   *
   * ⚠️ 这一段**没有自动化判据**（本仓没有 `.test.tsx`），与 `StatusBar` 的显示
   * 条件同一条：只能真机看。少了它的症状是"按了十几下下一处，列表里的高亮跑到
   * 看不见的地方去了"—— 而计数那一行还在如实更新，所以看起来像列表坏了。
   *
   * `block: 'nearest'` 只会滚动**最近的可滚动祖先**（也就是那个列表），
   * 不会顺手把外层容器也滚一下。
   */
  useEffect(() => {
    if (!findOpen || activeId === undefined) {
      return;
    }
    inputRef.current?.ownerDocument.getElementById(activeId)?.scrollIntoView({ block: 'nearest' });
  }, [findOpen, activeId]);

  if (!findOpen) {
    return null;
  }

  const first = Math.max(0, active - 12);
  const hasHits = results.hits.length > 0;

  return (
    <div
      className="app-find"
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
        if (event.key === 'Escape') {
          event.preventDefault();
          closeFind();
        }
      }}
    >
      <div className="app-find-row">
        <input
          ref={inputRef}
          className="app-find-input"
          type="search"
          role="searchbox"
          aria-label={t(MESSAGE_KEYS.findLabel)}
          aria-controls={hasHits ? LIST_ID : undefined}
          aria-activedescendant={activeId}
          placeholder={t(MESSAGE_KEYS.findPlaceholder)}
          autoComplete="off"
          spellCheck={false}
          value={composition ?? findQuery}
          onCompositionStart={event => setComposition(event.currentTarget.value)}
          onCompositionEnd={event => {
            setComposition(null);
            setFindQuery(event.currentTarget.value);
          }}
          onChange={(event) => {
            if (composition !== null || (event.nativeEvent as InputEvent).isComposing) setComposition(event.target.value);
            else setFindQuery(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
            if (hasHits && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
              event.preventDefault();
              stepFind(event.key === 'ArrowUp' ? -1 : 1);
              return;
            }
            if (event.key === 'Enter') {
              // Shift+Enter 往回找。两条都是**环绕**的（`moveSelection`）。
              event.preventDefault();
              stepFind(event.shiftKey ? -1 : 1);
            }
          }}
        />

        {/* `role="status"`：计数变化要让屏幕阅读器念出来 —— 查找的全部反馈
            就是这一行字。 */}
        <span className="app-find-count" role="status" aria-busy={finding}>
          {finding ? '…' : findCountLabel(findQuery, active, results)}
        </span>

        <button
          type="button"
          className="app-button app-button--icon"
          onClick={() => stepFind(-1)}
          disabled={!hasHits}
          aria-label={t(MESSAGE_KEYS.findPrev)}
          title={t(MESSAGE_KEYS.findPrevHint)}
        >
          <IconChevronUp />
        </button>
        <button
          type="button"
          className="app-button app-button--icon"
          onClick={() => stepFind(1)}
          disabled={!hasHits}
          aria-label={t(MESSAGE_KEYS.findNext)}
          title={t(MESSAGE_KEYS.findNextHint)}
        >
          <IconChevronDown />
        </button>
        <button
          type="button"
          className="app-button app-button--icon"
          onClick={closeFind}
          aria-label={t(MESSAGE_KEYS.findClose)}
          title={t(MESSAGE_KEYS.findCloseHint)}
        >
          <IconClose />
        </button>
      </div>

      {/* 空输入时给一句提示：否则一块空白看起来像"栏坏了"。 */}
      {findQuery.length === 0 ? <p className="app-find-note">{t(MESSAGE_KEYS.findEmptyHint)}</p> : null}

      {/* ⚠️ 被截断时必须说出来。列表只有前 200 行而计数写着 `200+`，两句
          一起看才是完整的事实。 */}
      {results.truncated ? (
        <p className="app-find-note">{t(MESSAGE_KEYS.findLimitNote, { limit: formatCount(FIND_LIMIT) })}</p>
      ) : null}

      {hasHits ? (
        <ul className="app-find-list" id={LIST_ID} role="listbox" aria-label={t(MESSAGE_KEYS.findResults)}>
          {results.hits.slice(first, first + 25).map((hit, offset) => {
            const index = first + offset;
            const snippet = snippetAround(blockTexts?.[hit.block] ?? '', hit.start, hit.end);
            return (
              <li
                // 同一块里可能有好几处命中，所以键要带上块内偏移。
                key={`${String(hit.block)}:${String(hit.start)}`}
                id={`${ITEM_ID_PREFIX}${String(index)}`}
                className="app-find-item"
                role="option"
                aria-setsize={results.hits.length}
                aria-posinset={index + 1}
                aria-selected={index === active}
                onClick={() => {
                  selectFind(index);
                }}
              >
                {snippet.clippedStart ? <span className="app-find-clip">…</span> : null}
                {highlightSegments(
                  snippet.text,
                  rangePositions(snippet.start, snippet.end),
                ).map((segment, at) => (
                  /* 段是"命中 / 未命中"交替的静态列表，用下标当 key 是安全的。 */
                  <span key={at} className={segment.hit ? 'app-find-hit' : undefined}>
                    {segment.text}
                  </span>
                ))}
                {snippet.clippedEnd ? <span className="app-find-clip">…</span> : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
