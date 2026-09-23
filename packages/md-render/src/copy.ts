/**
 * 「复制」这件事的**公共词汇**：状态、文案、复位时长，以及宿主的写手接口。
 *
 * ## 为什么单独一个文件
 *
 * 代码块的装具（`code/chrome.ts`）与表格的交互条（`table/paint.ts`）都要出
 * 复制按钮，而"状态属性值域 + 三个词的文案 + 复位多久"必须是**同一套** ——
 * 两处各写一份，分叉的那一刻不会有任何报错：两个按钮看起来都正常，
 * 只是**反馈的时长不一样**、或者一处写 `已复制` 另一处写 `复制好了`。
 * 界面上的不一致属于最难被自动化抓到的一类，所以这里只留一份真源。
 *
 * ⚠️ 这两处**相同的只有口径，不是位置**：代码块的复制是高频动作、常驻头部条；
 * 表格的复制要选格式（三种），住在展开面板里。位置不同是刻意的，
 * 见 `table/paint.ts` 里 `buildTableMenu` 的注。
 *
 * ## 这个文件是纯数据
 *
 * 一个 DOM 类型都不出现：它只回答"状态叫什么、文案是哪个键、多久复位"。
 * 于是它既能在裸 Node 里被测，也不会把 DOM 拖进判断层。
 */

import { MESSAGE_KEYS, type MessageKey } from './i18n.ts';

/**
 * 剪贴板的写手。**只有这一个方法** —— 读剪贴板是另一件事（权限、隐私），
 * 本应用用不上。
 *
 * 返回值必须是 `Promise`：宿主的 `navigator.clipboard.writeText` 会 reject
 * （权限被拒 / 文档没聚焦时真的会）。同步抛异常由应用层的接线兜成 reject。
 */
export interface ClipboardWriter {
  writeText(text: string): Promise<void>;
}

/** 空闲：按钮在等用户点。 */
export const COPY_IDLE = 'idle';

/** 写成功。 */
export const COPY_DONE = 'done';

/** 写失败（权限 / 非安全上下文 / 宿主没实现）。 */
export const COPY_FAILED = 'failed';

/** 复制反馈的三个状态。它**同时**是状态属性的值域。 */
export type CopyState = typeof COPY_IDLE | typeof COPY_DONE | typeof COPY_FAILED;

/**
 * 状态 → 文案**键**。**按钮文案就是反馈**，所以状态写在属性上、文案由状态推出来：
 * 两处各写一份迟早分叉（有一条用例钉着"每个状态都有键"）。
 *
 * ⚠️ T12d 起这里是**键**而不是中文串 —— 字在应用层的语言表里
 * （`apps/desktop/src/locales/zh-CN.ts`）。渲染核心一个中文字面量都不留：
 * 它要零运行时依赖、要能在裸 Node 里跑，而语言表会把"当前语言"这份全局状态拖进来。
 * 消费者拿 `t(message(COPY_KEYS[state]))` 去查表（`code/chrome.ts` / `table/paint.ts`）。
 */
export const COPY_KEYS: Readonly<Record<CopyState, MessageKey>> = {
  [COPY_IDLE]: MESSAGE_KEYS.copyIdle,
  [COPY_DONE]: MESSAGE_KEYS.copyDone,
  [COPY_FAILED]: MESSAGE_KEYS.copyFailed,
};

/**
 * 反馈停留多久（毫秒）。
 *
 * ⚠️ 它是一个**导出常量**，因为测试要按"等于这个时长"去筛定时器 ——
 * 接管去抖定时器时只能接管自己那一只（工作约定 8），把 `setTimeout` 整体换掉
 * 会把别的代码的定时器一起吞掉。
 */
export const COPY_RESET_MS = 2000;
