/**
 * 灯箱的**应用层接线** —— 回答"遮罩挂到哪个元素里"，并让它在换文档时收得掉。
 *
 * ## 为什么注入的是"工厂"而不是"实例"
 *
 * `md-render` 侧不能自己去读 `document.body`：那个包一条全局 `document` 都不读
 * （见它的 `index.ts`），测试也跑在裸 Node 里。所以"挂到哪儿"由应用决定，
 * 通过 `BuiltinPluginOptions.lightbox` 传进去。
 *
 * 传的是 `(doc) => Lightbox` 而不是现成的实例，理由很实际：`blocks.ts` 里的
 * 插件表是**模块级常量**，在 import 时就被造出来了 —— 那时候 `document.body`
 * 还不该被碰（而且碰了就没法在 Node 里 import 这个模块做测试）。
 * 工厂只在**第一块图片真的挂载时**才被调用。
 *
 * ## 为什么这里还要再记一份（`md-render` 已经按文档记过一次）
 *
 * 两处 `WeakMap` 回答的是两个不同的问题，都不是多余：
 *
 * * `md-render` 那份 —— "**一个文档一个灯箱**"。它保证两块图片共用同一个遮罩，
 *   而不是各弹一个（`image/figure.ts` 里有断言钉着）。
 * * 这一份 —— "**关得掉**"。`closeLightbox()` 得够得着那个实例。
 *   没有它，`mountDocument` 就没法在换文档时把上一份的遮罩收掉。
 */

import { MESSAGE_KEYS, createLightbox, type ImageLightbox, type Lightbox } from '@markdownbuddy/md-render';

import { t } from '../locales/i18n.ts';

/** 每个文档一个灯箱。用 `WeakMap` 而不是普通 `Map`：文档换掉了就该被回收。 */
const lightboxes = new WeakMap<Document, Lightbox>();

/**
 * 正文里那颗**放大按钮**的文案 —— 键盘用户打开灯箱的唯一入口（T12c）。
 *
 * 放在应用层而不是渲染核心：`md-render` 里一个中文字面量都不许有
 * （它要零运行时依赖、要能在裸 Node 里跑，T12d 还要按语言换这一串）。
 * 与 `reading/graph.ts` 那张文案表同一条分工 —— 那边给的是 `label: '放大查看'`。
 *
 * 文字同时当 `aria-label` 用（见 `figureNode`）：可见文字与无障碍名同一个串，
 * 读屏念出来的就是屏幕上写的那句。
 */
/**
 * 灯箱的注入项（`BuiltinPluginOptions.lightbox` 要的就是这个形状）。
 *
 * ⚠️ 工厂与文案**必须一起给**，所以这里是一个常量而不是两个导出：
 * 分开给的话，"接上了灯箱却忘了文案"的后果是键盘用户在正文里**找不到入口**，
 * 而屏幕上一切正常、没有任何报错。
 */
export const LIGHTBOX: ImageLightbox = {
  make: appLightbox,
  /**
   * ⚠️ **写成 getter 而不是常量**：渲染核心在**建图节点那一刻**
   * 读它（`image/figure.ts` 的 `lightbox?.zoomLabel`）。常量会在 import 那一刻就翻好，
   * 于是切语言时正文里那颗放大按钮永远停在旧语言上
   * —— 而且没有任何报错（本批最典型的静默故障）。
   *
   * 为什么是 getter 而不是一个函数：`ImageLightbox.zoomLabel` 的类型就是
   * `readonly zoomLabel: string`，而注入点只认这个形状 —— getter 正好合上，
   * 不得不改渲染核心的接口。
   */
  get zoomLabel(): string {
    return t(MESSAGE_KEYS.viewerOpen);
  },
};

/**
 * 取这个文档的灯箱（没有就造一个）。
 *
 * 遮罩挂在 `body` 上而不是正文容器里：正文容器有 `overflow: hidden` 与 `transform`
 * 之类的祖先（滚动、`position` 都在那里），`position: fixed` 在那种祖先下会被
 * 限制成"相对最近的变换祖先" —— 遮罩就盖不满窗口了。
 */
export function appLightbox(doc: Document): Lightbox {
  const existing = lightboxes.get(doc);
  if (existing !== undefined) {
    return existing;
  }

  const created = createLightbox(doc.body);
  lightboxes.set(doc, created);
  return created;
}

/**
 * 收掉这个文档里开着的灯箱（**幂等**）。
 *
 * 调用点只有一个：`mountDocument()` 在换文档时。换文档**不会**卸载 `DocumentBody`
 * （`nodes` 变了而已），而遮罩挂在 `document.body` 上 —— 不收掉它就会留在屏幕上
 * 挡着新文档，唯一的出路是按 Esc。
 *
 * 没开过灯箱的文档调它什么都不做（`WeakMap` 里查不到就直接返回，不碰 DOM）。
 */
export function closeLightbox(doc: Document): void {
  lightboxes.get(doc)?.close();
}
