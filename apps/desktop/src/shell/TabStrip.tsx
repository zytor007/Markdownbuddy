import { formatCount } from '../app/format.ts';
/**
 * 标签栏（T9d 第三批）。
 *
 * ## 这个组件里**没有判断**
 *
 * 顺序、上限、关掉之后激活谁、某个标签脏不脏、标签栏该不该出现 —— 全在
 * `shell/tabs.ts` 里（纯数据、裸 Node 可测）；正文缓存的取与存、读盘、
 * 写会话在 `app/store.ts` 里。本文件只做三件事：把列表画出来、把点击转成
 * store 的那几个动作、把键位提示从 `SHORTCUTS` 派生出来。
 *
 * 这不是洁癖：本仓**没有** `.test.tsx`、也不引 jsdom（`docs/04` §1.1 偏离 1），
 * 所以写在这里的判断**只能靠真机点**。留在组件里的每一行 `if`，
 * 都是一条没有机器判据的规则。
 *
 * ## ⚠️ 标签数 < 2 时**整个不出现**
 *
 * 判据在 `shell/tabs.ts` 的 `tabStripVisible`（有用例）。理由是这个产品
 * 首先是一个阅读器（`Toolbar.tsx` 头注）：一个标签的标签栏是一条约 30px 高的
 * 横条，里面写着的文件名**状态栏已经在写了** —— 净收益是零，代价是正文
 * 永久少 30px。
 *
 * ⚠️ 代价是**打开第二个文件时正文会往下跳一次**。接受它：那一次跳对应的是
 * 一件用户刚做完的事（他又开了一个文件），而且新的那块界面**本身**就是反馈。
 * 反过来"永远显示"的代价是每天都少 30px 正文 —— 前者一次，后者每次。
 *
 * ## 关闭按钮**不因为脏而禁用**
 *
 * 脏标签按下去不是"没反应"：`store.closeTab` 会拒绝关闭并给一句提示
 *（`notice`，由 `Banners` 显示）。禁用按钮反而更糟 —— 用户会以为
 * "这个标签关不掉"，而不知道该先去保存。**能关、但告诉你为什么没关**，
 * 与"点不动"是两件事。
 *
 * ## 选中态只由 `aria-selected` 表达
 *
 * 与 `FindBar` / `CommandPalette` / `ModeSwitch` 同一条纪律：另造一个类名的
 * 症状是"类名说选中、无障碍说没选中"，而两者各自看着都对。样式从同一个事实
 * 派生（`app.css` 里那条 `[aria-selected='true']`）。
 *
 * ⚠️ 包裹用的那个 `<div>` 上**没有** `data-active` 之类的第二个"选中"标记。
 * 视觉上的标签盒子就是那个 label（`app.css` 里 `.app-tab-label` 拿的才是底色与
 * 底边线），而关闭按钮是 label 的**兄弟**（`<button>` 不能嵌 `<button>`），用
 * 绝对定位浮在 label 的右端 —— 于是"包裹元素也得知道谁选中"这个需求根本不存在，
 * 少一个事实就少一处改一个忘一个的地方。
 *
 * ## 键位提示从 `SHORTCUTS` 派生，不写死
 *
 * `Mod+T` / `Mod+W` 那句提示是 `resolveAccelerator` 渲染出来的。写死 `'⌘T'`
 * 的症状是 Windows 用户看到 macOS 的键位，而那串字按下去什么都不会发生、
 * 也不报错（与 `ModeSwitch` / `Toolbar` 同一条）。
 *
 * ⚠️ 每个标签**不显示**它自己的 `Mod+1`…`Mod+9`：九个标签各带一个数字角标
 * 在视觉上是一排噪音，而"第几个标签对应哪个数字"是**位置**就能看出来的事。
 * 那九条键位的存在由命令面板之外的两处说明（`accelerator.ts` 的注与
 * `docs/04`）交代。
 */

import { useEffect, useRef, type KeyboardEvent } from 'react';
import { currentPlatform, resolveAccelerator, SHORTCUTS } from '../app/accelerator.ts';
import { isDirty } from '../app/save.ts';
import { useAppStore } from '../app/store.ts';
import { IconClose, IconPlus } from './icons.tsx';
import { moveSelection } from './selection.ts';
import { displayTabName, MAX_TABS, tabDirtyOf, tabStripVisible } from './tabs.ts';

import { MESSAGE_KEYS } from '@markdownbuddy/md-render';
import { useT } from '../locales/useT.ts';
export function TabStrip() {
  const t = useT();
  const tabs = useAppStore((state) => state.tabs);
  const document = useAppStore((state) => state.document);
  const savedText = useAppStore((state) => state.savedText);
  const activateTab = useAppStore((state) => state.activateTab);
  const closeTab = useAppStore((state) => state.closeTab);
  const openInNewTab = useAppStore((state) => state.openInNewTab);

  const strip = useRef<HTMLDivElement>(null);
  const activePath = document?.path ?? null;
  useEffect(() => {
    strip.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activePath]);

  function navigate(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let target;
    switch (event.key) {
      case 'ArrowLeft': target = moveSelection(index, -1, tabs.length); break;
      case 'ArrowRight': target = moveSelection(index, 1, tabs.length); break;
      case 'Home': target = 0; break;
      case 'End': target = tabs.length - 1; break;
      default: return;
    }
    event.preventDefault();
    strip.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[target]?.focus();
  }

  if (!tabStripVisible(tabs)) {
    return null;
  }

  const platform = currentPlatform();
  const newTabHint = resolveAccelerator(platform, SHORTCUTS.newTab);
  const closeHint = resolveAccelerator(platform, SHORTCUTS.closeTab);

  // 活动标签的身份就是 `document.path`（`store.ts` 头注那条"一份文档 = 一个标签"）。
  // 没有文档时（标签还在、正文还没读上来）它是 `null` —— 此时**没有任何一个**
  // 标签该画成选中，而"随便挑一个画成选中"会让用户以为那份文档已经打开了。
  // 活动标签的脏**现算**，非活动标签看它自己那个字段（`tabDirtyOf` 的两条分支）。
  const activeDirty = document === null ? false : isDirty(document, savedText);

  return (
    <div ref={strip} className="app-tabstrip" role="tablist" aria-label={t(MESSAGE_KEYS.tabStripLabel)}>
      {tabs.map((tab, index) => {
        const active = tab.path === activePath;
        const dirty = tabDirtyOf(tab, activePath, activeDirty);

        const suffix = (dirty ? t(MESSAGE_KEYS.tabUnsavedMark) : '') +
          (tab.saveError ? ' · ' + t(MESSAGE_KEYS.saveFailed) : '');
        return (
          <div className="app-tab"  key={tab.path} role="presentation">
            <button
              type="button"
              role="tab"
              className="app-tab-label"
              aria-selected={active}
              aria-label={tab.fileName + ' — ' + tab.path + suffix}
              tabIndex={active || (activePath === null && index === 0) ? 0 : -1}
              onKeyDown={(event) => navigate(event, index)}
              // `title` 给的是**完整路径**：标签栏上放不下它，而两个目录下的
              // 同名文件正是标签栏最容易让人搞混的一处。
              title={tab.path + suffix}
              onClick={() => {
                void activateTab(tab.path);
              }}
            >
              <span className="app-tab-name">{displayTabName(tab, tabs)}</span>
              {/* 未保存点。`aria-hidden` 是**必须**的：它是一个纯视觉标记，
                  而"有没有未保存的改动"已经写进上面那句 `title` 里了 ——
                  让屏幕阅读器把同一个事实念两遍只是噪音。 */}
              {tab.saveError ? <strong className="app-tab-error">{t(MESSAGE_KEYS.saveFailed)}</strong> : dirty ? <span className="app-tab-dot" aria-hidden="true" /> : null}
            </button>

            <button
              type="button"
              className="app-tab-close"
              // 名字里带上文件名：一排 × 按钮在无障碍树里长得一模一样，
              // 不写名字的话用户听到的是九个"关闭"。
              aria-label={t(MESSAGE_KEYS.tabClose, { name: tab.fileName + ' — ' + tab.path })}
              title={t(MESSAGE_KEYS.tabCloseHint, { name: tab.fileName + ' — ' + tab.path, hint: closeHint })}
              onClick={() => {
                closeTab(tab.path);
              }}
            >
              <IconClose size={12} />
            </button>
          </div>
        );
      })}

      {/* 新建标签的入口。⚠️ 它的**主入口**是工具栏那个按钮（`Toolbar.tsx`），
          这里这一条是给"标签已经排到一半、手在标签栏上"的时候用的 ——
          而且它顺带把 `Mod+T` 这个键位在界面上说了一次（`title` 里）。
          没有它的话，标签栏上只有"关"没有"开"，一排 × 看起来像是死路。 */}
      <button
        type="button"
        className="app-tab-new"
        aria-label={t(MESSAGE_KEYS.tabNewTab)}
        disabled={tabs.length === MAX_TABS}
        title={tabs.length === MAX_TABS ? t(MESSAGE_KEYS.toolbarTabLimit, { count: formatCount(MAX_TABS) }) : t(MESSAGE_KEYS.tabNewTabHint, { hint: newTabHint })}
        // ⚠️ 与工具栏那个按钮走**同一个** store 动作（`openInNewTab`）——
        // 两处各写一遍 `openViaDialog` 的话，行为分叉时没有任何症状。
        onClick={() => {
          void openInNewTab();
        }}
      >
        <IconPlus size={12} />
      </button>
    </div>
  );
}
