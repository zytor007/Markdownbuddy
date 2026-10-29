/**
 * 视口锚点（T14 第十批）。
 *
 * ## 它解决的问题
 *
 * 重解析之后，滚动容器里的 `scrollTop` 是**像素**，而它是"上一份正文的像素"。
 * 前面插入一段，那个像素没动，用户看到的内容就整体往下挪了一截 ——
 * **没有任何报错**，只是"读着读着，这段不是我刚才看的那段"。
 *
 * 虚拟化把这件事变得更明显：块是按高度模型摆的，模型换了，同一个 `scrollTop`
 * 落在**另一块**上。而 `sync` 只负责"按当前 `scrollTop` 挂哪几块"，它不知道
 * 用户原来在看哪一块 —— 那是这一层的事。
 *
 * 所以锚点是"**第几块 + 块内多少像素**"，不是"多少像素"。
 *
 * ## 为什么块内偏移可以照搬（这是本模块唯一一句需要论证的话）
 *
 * `moveScrollAnchor` 把块号换掉，`offset` **原样带过去**。成立的依据与第八批
 * 让 `findSpot` 的 `start` / `end` 原样带过去是**同一条**：`sources` 里认得回来的
 * 前提是那一块的源码区间一模一样 ⇒ 字节没变 ⇒ 渲染出来的东西没变 ⇒ 它的高度
 * 与内容都没变 ⇒ 第 300 个像素仍然落在同一个字上。
 *
 * ⚠️ 一旦这条依据不成立（哪天 `sources` 允许"区间不同但认作同一块"），
 * 这里就**静默错位**。所以判据里有一条专门钉"块号变了、偏移没变"。
 *
 * ## 为什么夹取而不是交 `null`
 *
 * 滚到文档最底部时，`contentTop` 会明显大于 `model.total()`（下面还有内边距，
 * 而 `scrollHeight - clientHeight` 把那一截也算进去了）。这时合理的答案不是
 * "没有锚点"，而是"最后一块 + 一个很大的偏移" —— 恢复时会被浏览器夹回
 * `scrollHeight - clientHeight`，于是仍然停在底部。交 `null` 的话，
 * **读到底的用户一重解析就被送回顶部**，而"读到最底部"是最常见的状态之一。
 *
 * 唯一的 `null` 是空文档（一块都没有，没有"第几块"这回事）。
 */

import { type HeightModel } from '@markdownbuddy/md-render';

import { moveBlockIndex } from '../app/reparse.ts';

/**
 * 视口顶部落在哪儿：某一块 + 块内像素偏移。
 *
 * `offset` 是**模型坐标**里的块内偏移（"这一块的顶边往下 300 像素"），
 * 不是屏幕坐标、也不是滚动坐标 —— 后两者还要各加一段，见 `reading/scroll.ts`
 * 的 `contentOrigin`。
 */
export interface ScrollAnchor {
  readonly block: number;
  readonly offset: number;
}

/**
 * 从**内容坐标**（模型坐标）读出视口锚点。
 *
 * 参数是 `contentTop` 而不是 `scrollTop`：那一段差值（正文内容原点）只有 DOM
 * 侧量得出来，见 `reading/scroll.ts` 的 `contentOrigin`。这一层只做纯算术，
 * 于是它能在裸 Node 里测。
 *
 * 块边界的归属跟着 `HeightModel.blockAt`：**半开区间**，恰好落在第 2 块末尾
 * 的偏移算第 3 块的 `offset = 0`。往返（`contentTopOfAnchor`）给出同一个数，
 * 所以这个选择不影响正确性 —— 但两处必须一致，否则锚点每过一轮就漂一格。
 */
export function scrollAnchorAt(model: HeightModel, contentTop: number): ScrollAnchor | null {
  if (model.count === 0) {
    return null;
  }

  // `NaN` / `Infinity` 进来只可能来自"容器还没量过尺寸"，那时没有可信的锚点。
  // 夹成 0 会让下一次重解析把用户送回顶部 —— 比不记更糟。
  if (!Number.isFinite(contentTop)) {
    return null;
  }

  // `blockAt` 自己处理负数（夹到第 0 块）与超出末尾（交哨兵 `count`），
  // 但**哨兵不能直接当块号用**：`offsetOf(count)` 会抛。夹到最后一块。
  const block = Math.min(model.blockAt(contentTop), model.count - 1);
  return { block, offset: Math.max(0, contentTop - model.offsetOf(block)) };
}

/**
 * 把锚点翻回**内容坐标**。块号越界（含非整数）交 `null`。
 *
 * 与 `scrollAnchorAt` 是往返的一对：`contentTopOfAnchor(m, scrollAnchorAt(m, x))`
 * 对任何 `x >= 0` 都等于 `x`（判据里逐组钉着）。
 *
 * ⚠️ 这里**不夹取**越界块号，与 `controller.blockTop` 同一个口径：块号来自
 * 外面（`sources` 平移的结果、或上一份文档），它可能不属于这一份。
 * 编一个合法块号出来会让视口停在一个没人要的位置上，而且不报错。
 */
export function contentTopOfAnchor(model: HeightModel, anchor: ScrollAnchor): number | null {
  const { block, offset } = anchor;

  if (!Number.isInteger(block) || block < 0 || block >= model.count) {
    return null;
  }
  if (!Number.isFinite(offset)) {
    return null;
  }

  return model.offsetOf(block) + Math.max(0, offset);
}

/**
 * 把锚点换到新坐标系：块号跟着 `sources` 走，块内偏移**原样带过去**。
 *
 * `sources` 是"新块号 → 旧块号"（`ReuseDecision` 那一列），所以这里问的是它的
 * 逆表 `moveBlockIndex`。认不回来（那一块被合并 / 劈开 / 自己变了）交 `null`
 * —— 调用方那时**什么都不做**，让 `scrollTop` 按像素留着。那是旧行为，
 * 保守但正确：块都换了，块内偏移确实没有意义。
 *
 * ⚠️ `sources` 全 `null`（`kind: 'fresh'`，也就是**换了一份文档**）时这里恒交
 * `null`。这条不是巧合，是"两列同口径"那条纪律的红利：调用方因此**不需要**
 * 额外判断"这是不是同一份文档" —— 换文档必然走 `fresh`，锚点自动作废。
 */
export function moveScrollAnchor(
  anchor: ScrollAnchor,
  sources: readonly (number | null)[],
): ScrollAnchor | null {
  const block = moveBlockIndex(anchor.block, sources);
  return block === null ? null : { block, offset: anchor.offset };
}

/**
 * 重解析之后**到底要不要**按锚点恢复，以及恢复到哪儿。交 `null` 就是不恢复。
 *
 * 这个函数存在的唯一理由是"把判断从组件里搬出来"。`DocumentBody` 里那一段
 * 原本有两行前置条件（`anchor === null` / `restoreTo !== null`），而本仓没有
 * `.test.tsx` —— 留在组件里就是**两行没有判据的判断**，改错了不会有任何东西变红。
 *
 * 两条前置条件挡的是两类不同的事：
 *
 * * `restoreTo !== null` —— 切标签 / 打开文档有**更明确的意图**（按比例回到
 *   原位）。两条都跑的话锚点会**覆盖**比例恢复，而症状是"切回来位置差一点"，
 *   没人会想到是重解析那条路干的。
 * * `anchor === null` —— 没有上一份（首次挂载）、或上一份读不出锚点
 *   （空文档、容器没量过尺寸）。
 *
 * 顺序上先判 `restoreTo`：它是"这一轮压根不该走这条路"，与锚点有没有无关。
 */
export function resolveScrollRestore(
  anchor: ScrollAnchor | null,
  sources: readonly (number | null)[],
  restoreTo: number | null,
): ScrollAnchor | null {
  if (restoreTo !== null) {
    return null;
  }
  if (anchor === null) {
    return null;
  }
  return moveScrollAnchor(anchor, sources);
}
