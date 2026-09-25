/**
 * `useT()` —— 给 React 组件的那一层（**极薄**）。
 *
 * ## 它解决的问题
 *
 * 组件里直接 `import { t }` 也能出字，但**切语言时组件不会重渲染**：
 * `t` 每次调用现查当前语言，可 React 不知道"语言变了"，于是那一棵子树停在旧语言上。
 * 这正是本批最可能踩的静默故障第 1 条"切了语言，正文里有一部分没变"的外壳版本 ——
 * 只不过正文那一半靠"整篇重挂"解决，外壳这一半靠这里。
 *
 * ## 为什么是 `useSyncExternalStore`
 *
 * 本仓已有先例（`shell/StatusBar.tsx` 订阅 `HIGHLIGHT`、`reading/highlight.ts` 的
 * 状态快照），语言这一份全局状态与它们同形状：一个模块级的当前值 + 一组订阅者。
 * 用它而不是 `useState` + `useEffect` 的理由也一样：**不能在渲染期订阅**，
 * 也不能漏掉"订阅建立之前就已经变了"的那一次。
 *
 * ⚠️ `getSnapshot` 必须返回**同一个值**当语言没变 —— 这里返回的是字符串
 * （`'zh-CN'` / `'en-US'`），相等即同一个值，不会像返回新对象那样把组件拖进无限重渲染
 * （`reading/highlight.ts` 的文件头记着这条坑）。
 *
 * ⚠️ 返回值就是 `t` **本身**（不包一层）：包一层的话每次渲染都是一个新函数，
 * 拿它当依赖的 `useEffect` 会每帧重跑。
 */

import { useSyncExternalStore } from 'react';

import { currentLanguage, subscribeLanguage, t } from './i18n.ts';

/** 订阅当前语言，并把取词器交回给组件。 */
export function useT(): typeof t {
  useSyncExternalStore(subscribeLanguage, currentLanguage, currentLanguage);
  return t;
}
