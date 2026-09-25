/**
 * 外部变更的判定 —— **纯数据、零 DOM**（T9e）。
 *
 * ## 它要回答的两个问题
 *
 * | 问题 | 函数 | 写错的症状 |
 * |---|---|---|
 * | 这次"磁盘变了"到底是不是真的变了？ | [`classifyChange`] | 自己保存一次就弹一条横幅，用户以为有人动了文件 |
 * | 这个状态下横幅该给哪些动作？ | [`promptFor`] | **在用户有未保存改动时给出「接受」，一点就丢** |
 *
 * 第二个是载荷性的：它是"拦住"那条决策的唯一落点。所以它住在纯数据里、
 * 有测试钉着，而不是散在组件的 JSX 条件里 —— 那种写法改一个字就没人守了。
 *
 * ## 为什么"自己保存"会绕回来
 *
 * 保存是我们自己写的盘，但监听器**不知道**这件事：它只看见"这个路径被碰过"。
 * 于是每次保存之后都会来一条变化通知。区分手段是**比内容**：
 *
 * > 磁盘上的文本与 `savedText` 逐字相同 ⇒ 这不是外部变更。
 *
 * 比时间戳可靠得多（部分文件系统的时间精度只到秒，而"同一秒内改两次"是常态），
 * 也比在 Rust 侧维护"我刚写过什么"的一张表简单 —— 那张表还要处理写失败的情况。
 *
 * ## 三种"不用吵用户"的情形
 *
 * | 判定 | 什么时候 | 界面 |
 * |---|---|---|
 * | `same` | 磁盘与我们认定的那份逐字相同 | 不弹 |
 * | `converged` | 磁盘变了，但**恰好变得和我们内存里一样** | 不弹，静默认账 |
 * | `clean` | 磁盘真的变了，我们这边没有未保存改动 | 弹，可直接接受 |
 * | `dirty` | 磁盘真的变了，我们这边**有**未保存改动 | 弹，但**不给接受** |
 *
 * `converged` 单独占一档，是为了避免一个"点了没反应"的横幅 ——
 * 内容已经一致，接受是空操作，弹出来只会让人以为按钮坏了。
 *
 * ## "静默认账"具体是什么
 *
 * 不弹横幅的两档不是"什么都不做"，它们各有一件必须做的事（落在 `store.ts`
 * 的 `refreshExternal` 里）：
 *
 * | 判定 | 要做的账 | 不做的话 |
 * |---|---|---|
 * | `same` | 把**并发令牌**（字节数 / 修改时间）换成刚读回来的那份 | 文件被"碰过但内容没变"（`touch`、同步工具重写、编辑器无改动保存）之后，**保存永远失败** —— 闸门比的是令牌，而用户什么都没做错 |
 * | `converged` | 把 `savedText` 换成磁盘上那份 | 磁盘已经和屏幕上一模一样了，状态栏却还写着"未保存"，且按保存会白写一次盘 |
 *
 * ⚠️ 两件都**只碰令牌与 `savedText`，不碰正文** —— 正文是用户的。
 * 这一点是载荷性的：`same` 那一路完全可能发生在"用户有未保存改动"的时候。
 *
 * ## 文案也在这一层
 *
 * [`promptFor`] 交回的 `note` 就是横幅正文。它住在这里而不是组件里，是因为
 * `dirty` 那一段要回答"**为什么这个横幅没有接受按钮**" —— 那是决策的一部分，
 * 而不是排版的一部分。
 */

import { MESSAGE_KEYS } from '@markdownbuddy/md-render';

import { t } from '../locales/i18n.ts';
/** 一次"磁盘变了"通知该被当成什么。 */
export type ChangeVerdict = 'same' | 'converged' | 'clean' | 'dirty';

/** [`classifyChange`] 的输入。三个文本都是 `md-fs` 规范化过的（换行恒为 `\n`）。 */
export interface ChangeInput {
  /** 刚读回来的磁盘文本。 */
  readonly diskText: string;
  /**
   * 我们认定的"磁盘上那份内容" —— 最后一次读或写成功之后记下的。
   *
   * `null` 表示"还没有认定过"（比如刚启动、还没读到文件）。那时一律按最保守的
   * [`ChangeVerdict`] 处理，不猜。
   */
  readonly savedText: string | null;
  /** 内存里当前的正文（用户可能已经改过）。 */
  readonly localText: string;
}

/**
 * 判定这次变化该怎么办。
 *
 * ⚠️ **`same` 必须排在最前面**，这一点是载荷性的：它回答的是"这次通知根本
 * 不是外部变更"，后面几条回答的是"确实是外部变更，但……"。把它挪到后面，
 * 每次自己保存都会先走一遍后面的分支 —— 而它的判据（比 `savedText`）
 * 恰恰是唯一能认出"这是我自己写的"的那条。
 *
 * 而 `converged` 与 `clean` 的先后**无所谓**。这不是推测：突变验证试过把两者
 * 互换，34 处突变里它没有让任何一条用例变红。原因是它们同时成立意味着
 * `diskText === localText === savedText`，而那种输入在第一步就被 `same` 截住了。
 * 把 `converged` 写在前面只是因为它更具体、读起来更顺。
 */
export function classifyChange(input: ChangeInput): ChangeVerdict {
  if (input.savedText !== null && input.diskText === input.savedText) {
    return 'same';
  }

  if (input.diskText === input.localText) {
    return 'converged';
  }

  if (input.savedText !== null && input.localText === input.savedText) {
    return 'clean';
  }

  return 'dirty';
}

/** 某个判定在界面上表现成什么。 */
export interface ChangePrompt {
  /** 要不要显示横幅。`false` 表示这次变化由调用方静默处理。 */
  readonly show: boolean;
  readonly verdict: ChangeVerdict;
  /**
   * 横幅正文。
   *
   * ⚠️ `dirty` 那一档是**载荷**：横幅上不给接受按钮，所以这一段是用户唯一能
   * 知道"为什么没有"的地方。省掉它，用户看到的是一个缺了主按钮的横幅 ——
   * 他会以为功能坏了，而不是"这样做是为了别丢东西"。
   *
   * `show` 为 `false` 的两档是空串：它们**从来不渲染**，写一段文案出来只会
   * 让下一个人以为那两档也有界面。
   */
  readonly note: string;
  /**
   * 横幅上「接受」按钮的文案。
   *
   * `null` 表示**这个状态下没有直接接受的入口** —— 有未保存改动时正是如此。
   * 那种情况下的接受只出现在差异视图里，且文案必须写明"丢弃本地改动"。
   */
  readonly acceptLabel: string | null;
  /** 本地有未保存改动、接受会丢东西。界面据此把话说清楚。 */
  readonly conflict: boolean;
  /** 差异视图里要不要给出"丢弃本地改动、接受磁盘版本"那个动作。 */
  readonly forceAccept: boolean;
}

/**
 * 判定 → 界面动作。**这张表就是"拦住"那条决策本身。**
 *
 * ⚠️ 组件不许自己判断"要不要给接受按钮"。加一处绕过，那条决策就少一处守卫，
 * 而它的失败方式是**静默丢用户的数据**。
 */
export function promptFor(verdict: ChangeVerdict): ChangePrompt {
  switch (verdict) {
    case 'same':
    case 'converged':
      // 空文案：这两档不弹横幅（见 `note` 的注）。
      return { show: false, verdict, note: '', acceptLabel: null, conflict: false, forceAccept: false };
    case 'clean':
      return {
        show: true,
        verdict,
        note: t(MESSAGE_KEYS.externalChangedNote),
        acceptLabel: t(MESSAGE_KEYS.externalAcceptLabel),
        conflict: false,
        forceAccept: false,
      };
    case 'dirty':
      return {
        show: true,
        verdict,
        // 这一段解释了**为什么这个横幅上没有接受按钮**。
        note: t(MESSAGE_KEYS.externalDirtyNote),
        // 刻意是 `null`：横幅上**没有**这个按钮。用户要么去看差异，
        // 要么拒绝这次变更、先处理自己的改动。
        acceptLabel: null,
        conflict: true,
        forceAccept: true,
      };
  }
}

/**
 * 差异视图里那个"接受"的文案。
 *
 * 单独一个函数，因为它只在**一个**地方出现，而它的措辞承担着全部风险提示 ——
 * 三个字必须让用户明白"我这里的改动会没"。
 */
export function forceAcceptLabel(): string {
  // 同 `diff.ts` 的 `coarseNote`：常量会在 import 那一刻冻住语言，所以写成函数。
  return t(MESSAGE_KEYS.externalForceAcceptLabel);
}
