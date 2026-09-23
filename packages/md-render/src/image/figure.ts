/**
 * 图片块：把"段落里只有一张图"在 **DOM 侧**换成 `<figure>` + `<figcaption>`。
 *
 * ## 为什么图注必须留在视图层（这是本项目里一次**有判据的**架构选择）
 *
 * 提示框与脚注都是**结构**改动（前者把 `[!NOTE]` 那行从树里去掉、后者多出一个
 * `<section>`），而它们都留在渲染树里、直接进 `html.ts` 的产物。它们成立的前提是
 * **两份语料根本不覆盖那些构造**（GFM 0.29 里没有 alert；含 `[^` 的用例是 0 条）——
 * 这一点写在 `spec-compare.ts` 的 `DECORATIONS` 注释里。
 *
 * 图片**恰恰相反**：两份语料里有 **40 条**用例是"段落只含一张图片"
 * （commonmark #517 / #572–#591，gfm 同编号段），其中 #572 `![foo](/url "title")`
 * 正好带 `title`。把 `p` 换成 `figure` 会当场打破 CommonMark 652 / GFM 672 两道门禁。
 *
 * 而且没有退路：`spec-compare.ts` 的剥离名单只剥**属性**，不剥**结构** ——
 * 要"渲染成 figure、对拍时翻译回 p"就得往那份名单里加一条结构翻译，
 * 那等于宣布"门禁允许我任意改结构"，它也就不再是门禁了。
 *
 * 于是：**核心树保持 `<p><img></p>` 一个字都不动，figure 只在 DOM 侧生成。**
 * 代价是同一棵树在两条落地通道上形态不同：
 *
 * | 通道 | 是谁的口径 | 图片块长什么样 |
 * |---|---|---|
 * | `html.ts` → 字符串 | **与规范对拍**（spec 门禁、往返校验） | `<p><img …></p>` |
 * | `mount.ts` → 真 DOM | **给人看**（阅读视图） | `<figure><img …><figcaption>…</figcaption></figure>` |
 *
 * 这是这个差异**唯一**存在的地方，两侧都有断言钉着：本文件的测试断言 DOM 侧
 * **必须**是 figure，而"树里不许出现 figure"由两道 spec 门禁（652 + 672）兜住 ——
 * 谁把 figure 挪进 `render.ts`，40 条用例会立刻红给他看。
 *
 * ## 认哪几种形态
 *
 * `p` 里**恰好一个元素子节点**（空白文本不算），且它是：
 *
 * * 一张裸 `img` —— 最常见的写法；
 * * 或者一个 `a`、里面恰好一张 `img` —— `[![moon](moon.jpg)](/uri)`。
 *
 * 第二种仍然算 figure（图还是独立成块、标题照样显示），但**不给灯箱触发器**：
 * 作者显式给了链接，点击就该去链接，两个"点击后的归宿"不能同时装在一个元素上。
 * 这条判据在 `figureLightboxImage()` 里，与这里分开写是为了让"图注"和"灯箱"
 * 各自能单独被推翻。
 *
 * 灯箱还有一条判据：**图得有 `src`**。`![]( )` 这种写法产出的 `<img>` 没有可
 * 显示的地址，点了只会弹出一个破图框 —— 那比"点了没反应"更糟（用户以为图坏了）。
 * 三条判据（链接 / src / 有没有注入灯箱）都收在 `figureLightboxImage()` 与
 * `wireLightbox()` 里，没有一条散落在插件表那边。
 *
 * ## 图注只认 `title`，不拿 `alt` 兜底
 *
 * `![说明](/img.png "图 1 · 渲染管线")` 里的 `title` 是**作者显式写的说明文字**，
 * 拿它作图注没有歧义。
 *
 * `alt` 则**不是**同一件东西：它是"给屏幕阅读器与加载失败看"的替代文本，
 * 现代写法里它可以是相当长的一句描述。把它变成正文图注，会让
 * `![GitHub Actions 构建状态徽章](badge.svg)` 这类**装饰性**图片突然多出一行字 ——
 * 而作者从来没有要求显示它。（Pandoc 的 `implicit_figures` 就是这么干的，
 * 那是 2000 年代"alt 就是简短说明"的假设。）
 *
 * 所以：**没有 `title` 就不做图注**，图仍然进 `<figure>`（它本来就是独立成块的
 * 插图），只是没有 `<figcaption>`。
 *
 * ## 放大按钮：键盘用户打开灯箱的**唯一**入口（T12c 收口的那条缺口）
 *
 * `docs/04` §T4e 登记过一条**已知的无障碍缺口**：灯箱的触发是"点图"，而图不在
 * Tab 序列里 ⇒ **键盘用户根本打不开灯箱**。当时记下的解法是"图片块整体可聚焦
 * + 一个可见的放大按钮"，并写明"那属于 M5 的无障碍专项"—— 就是这里。
 *
 * 定下来的形态是**只加一颗可见的 `<button>`**（真按钮：Tab 到得了、Enter / Space
 * 打得开、焦点环由浏览器给），而 `figure` 自己**不**额外进 Tab 序列。理由是
 * 停靠点数量：图片块整体可聚焦的话，一张图要按两次 Tab 才过得去，而正文里
 * 图往往连着出现 —— 对键盘用户那是**退步**。
 *
 * 三条边界：
 *
 * * **按钮只在能打开灯箱的图上建**（判据仍是 `figureLightboxImage()`：裸图 + 有
 *   `src`）。链接着的图与没有 `src` 的图**不建按钮** —— 建一个按不动的按钮
 *   比没有按钮更糟。
 * * **没注入灯箱就一个按钮都不建**（红线 14：链路没接就不给入口）。所以"按钮在"
 *   与"点了有反应"是同一件事，没有第二态可以对错。
 * * **文案由注入方给**（`ImageLightbox.zoomLabel`），渲染核心一个中文字面量都不加 ——
 *   与 `graph/paint.ts` 的 `openViewer.label` 同款，T12d 加语言表时这一层不用动。
 */

import { createNode } from '../mount.ts';
import { element, isElement, text, type ElementNode, type RenderNode } from '../node.ts';
import { type BlockPlugin } from '../registry.ts';
import { type Lightbox } from './lightbox.ts';

/** 图注的来源属性。写成常量是为了让测试与实现引用同一份 —— 改它要连着改断言。 */
export const FIGURE_CAPTION_ATTR = 'title';

/**
 * 放大按钮的标记属性。CSS 与测试都按它找那颗按钮。
 *
 * 值只有 `open` 一个 —— 与 `LIGHTBOX_ATTR` 同一个立场：按钮**在**就代表
 * "这张图能放大"。不能放大的图**根本不建**按钮（见 `figureNode`），
 * 所以这里没有 `disabled` 之类的第二态。
 */
export const IMAGE_ZOOM_ATTR = 'data-image-zoom';

/** `IMAGE_ZOOM_ATTR` 的值。 */
export const IMAGE_ZOOM_OPEN = 'open';

/** 一个"图片块"认出来的东西。`null` 表示这一块不是图片块。 */
export interface ImageFigure {
  /** 那张 `<img>` 节点。 */
  readonly img: ElementNode;
  /** 包着它的 `<a>`（`[![…](…)](…)`）；裸图片是 `null`。 */
  readonly link: ElementNode | null;
  /** 图注文字（来自 `title`）；没有就是 `null`。 */
  readonly caption: string | null;
}

/** 图注属性值 → 图注文字。空白串按"没有图注"处理。 */
export function captionOf(img: ElementNode): string | null {
  const raw = img.attrs[FIGURE_CAPTION_ATTR];
  if (raw === undefined) {
    return null;
  }
  const trimmed = raw.trim();
  return trimmed === '' ? null : trimmed;
}

/**
 * 这一块是不是"只含一张图片"的段落？是的话把它认出来的东西交出来。
 *
 * **非空白的文本子节点会否掉整个判定**：`看这张图 ![a](x.png)` 是"段落里有一张图"，
 * 不是"图片块" —— 给它套 figure 会把那段文字一起卷进图注区域，而它根本不是图注。
 */
export function imageFigure(node: RenderNode): ImageFigure | null {
  if (!isElement(node) || node.tag !== 'p') {
    return null;
  }

  const only = soleElementChild(node);
  if (only === null) {
    return null;
  }

  if (only.tag === 'img') {
    return { img: only, link: null, caption: captionOf(only) };
  }

  if (only.tag === 'a') {
    const inner = soleElementChild(only);
    if (inner !== null && inner.tag === 'img') {
      return { img: inner, link: only, caption: captionOf(inner) };
    }
  }

  return null;
}

/**
 * 灯箱**该不该**接管这一块的点击？该的话交出那张要显示的图。
 *
 * 单独一个函数的理由：灯箱的判据比图注多两条（**被链接包着的图片不给触发器**、
 * **没有 `src` 不给触发器**），分开写才能各自被单独推翻 —— 合成一个
 * `imageFigure` 的返回值以后，"为什么链接图没有灯箱"就成了一条要顺着代码
 * 读出来的隐含约定。
 *
 * 注意它返回的是**渲染节点**（纯数据），不是 DOM 元素：这一层的每一行都要能在
 * 裸 Node 里跑。DOM 元素由 mounter 自己在建完 figure 之后取（见 `wireLightbox`）。
 */
export function figureLightboxImage(figure: ImageFigure): ElementNode | null {
  if (figure.link !== null) {
    return null;
  }

  const src = figure.img.attrs['src'];
  if (typeof src !== 'string' || src.trim() === '') {
    return null;
  }

  return figure.img;
}

/**
 * 放大按钮的注入项。`null` = 这一块**不建**按钮（红线 14：链路没接就不给入口）。
 */
export interface FigureZoom {
  /** 按钮的**可见文字**与 `aria-label`（同一个串，见 `graph/paint.ts` 的同款）。 */
  readonly label: string;
}

/**
 * 把认出来的东西造成 `<figure>` 渲染节点。
 *
 * 造的是**渲染节点**（纯数据），落地交给 `mount.ts` 的 `createNode` ——
 * 图注这一块不自己建 DOM，否则"节点怎么变 DOM"就有第二份实现，
 * 而两份实现迟早会在属性、子节点顺序上分叉。
 *
 * ## 子节点顺序是**载荷性**的
 *
 * `[img, button?, figcaption?]`：
 *
 * * `img` 必须在**第一位** —— `builtImage()` 靠它取灯箱触发器（那条不变量
 *   只有这一处依赖），而 `figureLightboxImage()` 认下的块一定会走到那儿。
 * * `figcaption` 必须在**最后一位**（HTML 规范要求它是 `figure` 的首个子节点
 *   或末个子节点）⇒ 放大按钮只能夹在中间。
 * * 默认不给 `zoom` 时形态与 T12c 之前**逐字相同** —— 既有断言不用改口径。
 */
export function figureNode(figure: ImageFigure, zoom: FigureZoom | null = null): ElementNode {
  const children: RenderNode[] = [figure.link ?? figure.img];

  if (zoom !== null) {
    children.push(
      element(
        'button',
        {
          // 默认 `type` 是 `submit`：万一这一块落进 `<form>` 里，点一下会提交并刷新页面。
          type: 'button',
          [IMAGE_ZOOM_ATTR]: IMAGE_ZOOM_OPEN,
          'aria-label': zoom.label,
        },
        [text(zoom.label)],
      ),
    );
  }

  if (figure.caption !== null) {
    // `figcaption` 放最后：HTML 规范要求它得是 figure 的**第一个或最后一个**子节点。
    children.push(element('figcaption', {}, [text(figure.caption)]));
  }

  return element('figure', {}, children);
}

/**
 * 图片块的 mounter：把注册表交给它的那个 `<p>` **换成** `<figure>`，并把灯箱接上。
 *
 * ## 换标签这件事为什么在这里做
 *
 * "这一块是什么"只有一个定义处（`blocks.ts` 里的一条记录：`match` / 估算 /
 * mounter 全在一起）。要是在 `mount.ts` 的通用建树里加一条"段落只含图片就出
 * figure"，那条判据就有两份实现（插件一份、建树一份），而 `mount.ts` 的定位是
 * "很薄、没有测试之外的逻辑"。
 *
 * 换标签**不改变块的边界**（同一个位置、数量与顺序都没变），所以按窗口现建现插的
 * 虚拟化不受影响。但要留意的是另一件事：`elements` 映射里存的会是**换之前**那个
 * `<p>`，所有"拿旧引用去操作 DOM"的地方都会操作到一个游离节点 —— 那条静默故障记在
 * `apps/desktop/src/reading/virtual.ts` 的 `refreshElements` 里（每帧从 DOM 回读）。
 *
 * ## 为什么用 `parentNode.replaceChild` 而不是 `el.replaceWith`
 *
 * 两者都在规范里，但 `replaceChild` 只要求 `Node`，`replaceWith` 要 `ChildNode` ——
 * 后者的类型收窄在替身 DOM 上要多一次没意义的 cast。而且 `replaceChild` 那条路径
 * 顺带给出了"元素必须已经在文档里"这个前提的显式检查。
 *
 * ## 灯箱：一个文档一个，由这里记住
 *
 * 遮罩挂在**文档根**上（见 `image/lightbox.ts`），所以同一个文档里的两块图片
 * 必须共用同一个灯箱 —— 各带一个的话，点第一张弹出遮罩 A、点第二张弹出遮罩 B，
 * 两层叠着，按一次 Esc 只关掉上面那层。
 *
 * "按文档唯一"这条保证放在**这里**（`WeakMap`）而不是交给调用方去记得：
 * 结构性的东西写不出来"忘了记忆"。调用方那只工厂只回答一个问题 ——
 * **遮罩挂到哪个元素里**（`apps/desktop` 传的是 `doc.body`）。
 */
export type LightboxFactory = (doc: Document) => Lightbox;

/**
 * 灯箱的注入项：**工厂与放大按钮的文案一起给**。
 *
 * 为什么不是两个独立的可选项（`lightbox` + `zoomLabel`）：那两处判据一定会分叉，
 * 而分叉的两种症状**都不报错** —— "灯箱接上了、键盘用户还是打不开"（忘了给文案）
 * 与"按钮建出来了、点了没反应"（给了文案没给工厂）。合成一项之后，
 * "接了就两样都有"是**结构性**的，不靠记性。
 */
export interface ImageLightbox {
  /** 按文档造灯箱（一个文档一个遮罩）。 */
  readonly make: LightboxFactory;
  /** 放大按钮的可见文字与 `aria-label`（同一个串）。 */
  readonly zoomLabel: string;
}

export function createImageMounter(
  lightbox?: ImageLightbox,
): NonNullable<BlockPlugin['mount']> {
  // 插件表只造一次 mounter，而"一个文档一个灯箱"是这里的责任 —— 所以记忆点也在这里。
  const lightboxes = new WeakMap<Document, Lightbox>();

  const lightboxIn = (doc: Document): Lightbox | null => {
    if (lightbox === undefined) {
      // 没注入 = 不接管点击：图注照旧，只是点图不会放大、也**不建放大按钮**。
      // 与公式那边"没注入就没有 mounter"同一个立场 —— 两个状态必须能区分开。
      return null;
    }
    const existing = lightboxes.get(doc);
    if (existing !== undefined) {
      return existing;
    }
    const created = lightbox.make(doc);
    lightboxes.set(doc, created);
    return created;
  };

  /**
   * 一次算清"这一块要不要放大入口"：`target` 与 `zoom` 出自**同一个**
   * `figureLightboxImage()`。
   *
   * 分成两处算的话，两处迟早分叉，而分叉的症状是"按钮在、点了没反应"
   * （或者反过来：图能点开、按钮却没建）—— 两种都不报错。所以这里只出口一次，
   * `figureNode`（建不建按钮）与 `wireLightbox`（接不接监听）都吃这一份结论。
   */
  const entryFor = (
    figure: ImageFigure,
    live: Lightbox | null,
  ): { readonly zoom: FigureZoom | null; readonly target: ElementNode | null } => {
    // ⚠️ 文案在**注入项**上（`ImageLightbox.zoomLabel`），不在每文档一个的控制器上
    // —— 两者是两种东西：控制器按文档造，文案全局一份。
    // `live !== null` 蕴含"注入了灯箱"（`lightboxIn` 只在没注入时交回 `null`），
    // 但 TS 推不出这条蕴含 ⇒ 先从注入项上把文案取出来；取不到就是同一种"没接"。
    const label = live === null ? null : (lightbox?.zoomLabel ?? null);
    if (label === null) {
      return { zoom: null, target: null };
    }
    const target = figureLightboxImage(figure);
    if (target === null) {
      return { zoom: null, target: null };
    }
    return { zoom: { label }, target };
  };

  return (el, context) => {
    const figure = imageFigure(context.block.node);
    if (figure === null) {
      // `match` 认下的块却重算不出 figure = 两处判据分叉了。当场炸，
      // 而不是留一个没换成的 `<p>` 在页面上 —— 后者看起来只是"图注没生效"。
      throw new Error(
        '图片块插件拿到了读不出图片的节点：match 的判据（imageFigure）' +
          '与 mounter 里重算的结果必须一致。',
      );
    }

    const doc = el.ownerDocument;
    const lightbox = lightboxIn(doc);
    const entry = entryFor(figure, lightbox);

    const parent = el.parentNode;
    if (parent === null) {
      throw new Error(
        '图片块拿到的元素没有父节点 —— 换标签要求它已经挂在文档里（挂载路径是' +
          '"先 insertBefore 进正文、再 registry.mount"，元素此刻应当已经有父节点）。',
      );
    }

    // `built` 与 `unwire` 都必须是**可变**的：`update` 会把它们换成新的一对。
    // 写成 `const` 的话第二次 `update` 会拿一个已经游离的旧节点当锚点，
    // 而第一次更新看起来完全正常 —— 典型的"只在连着改两次时才出问题"。
    //
    // 这个 `as Element` 是**类型收窄**，不是运行时的赌一把：`createNode` 的签名是
    // `RenderNode → Node`（它也得处理文本节点），而这里传进去的一定是元素节点
    // （`figureNode` 的返回类型就是 `ElementNode`）。下面 `builtImage()` 里那句
    // `tagName` 检查会当场证伪它。
    let built = createNode(figureNode(figure, entry.zoom), doc) as Element;
    let unwire = wireLightbox(built, entry.target, lightbox);
    parent.replaceChild(built, el);

    return {
      // 窄失效时按新节点重造一份，走的是与挂载同一条路径（`createNode(figureNode(…))`）
      // —— 两条路径各写一遍迟早在属性或子节点顺序上分叉。
      update(next) {
        const replaced = imageFigure(next);
        if (replaced === null) {
          throw new Error('图片块收到的新节点读不出图片 —— 与 match 的判据分叉了。');
        }
        const holder = built.parentNode;
        if (holder === null) {
          throw new Error('图片块已经被从文档里摘掉了，没法更新它。');
        }

        // 换上去的节点要**重算一次**入口判据：`update` 交来的是一份新节点，
        // 它的 `src` / 链接可以跟上一次不同（比如从"有图"改成"没有 src"）。
        const nextEntry = entryFor(replaced, lightbox);
        const nextBuilt = createNode(figureNode(replaced, nextEntry.zoom), doc) as Element;
        // 顺序要紧：先摘旧监听，再换节点，最后给新节点接线。反过来的话
        // 中间会有一小段"旧 img 已被丢掉、但它的监听还挂在上面"的时刻。
        unwire();
        holder.replaceChild(nextBuilt, built);
        built = nextBuilt;
        unwire = wireLightbox(nextBuilt, nextEntry.target, lightbox);
      },
      /**
       * 清掉灯箱触发器上的那个点击监听。
       *
       * 严格说，元素被丢弃时监听会跟着一起被回收 —— 所以这里**不是**在补一个
       * 不然就会泄漏的洞。照摘的理由是契约（"虚拟化会频繁 destroy，漏一个监听
       * 就是一条泄漏"）与将来的复用：虚拟化完全可能把元素留着复用，
       * 那一刻"元素还在、监听也还在"就是真的泄漏。
       *
       * 与公式块的 `destroy`（有意为空）不同：那边**确实**没有可清的东西。
       */
      destroy() {
        unwire();
      },
    };
  };
}

/**
 * 把灯箱的**两个**入口接上：点那张图（鼠标）、或按那颗放大按钮（键盘）。
 * 交回"摘掉监听"的函数。
 *
 * ## 为什么是两颗入口
 *
 * 点图放大只服务鼠标 —— 图不在 Tab 序列里，键盘用户**根本进不来**
 * （`docs/04` §T4e 登记的那条缺口）。放大按钮补的就是这一条：它是真 `<button>`，
 * Tab 到得了、Enter / Space 打得开、焦点环走全局那条 `:focus-visible`。
 *
 * ## 触发器装在 `img` 与按钮上，不是装在 `figure` 上
 *
 * `figure` 里除了图还有 `figcaption`（可能还有放大按钮）。装在 `figure` 上的话，
 * 点图注也会弹灯箱 —— 而用户点图注往往只是想选中那行字。
 *
 * ## 判据只有一处：`entryFor()`
 *
 * 链接包着的图、没有 `src` 的图、没注入灯箱 —— 三种情况在 `entryFor()` 那里
 * `target` 就是 `null`，于是**按钮根本没建**、这里也直接交回空函数。
 * 这一层**不做第二遍判断**（比如再查一次 `figure.link`）：两处判据一定会分叉，
 * 而分叉的症状是"某些图点了没反应"或"Tab 到一个按不动的按钮"，都没有报错。
 */
function wireLightbox(
  built: Element,
  target: ElementNode | null,
  lightbox: Lightbox | null,
): () => void {
  if (lightbox === null || target === null) {
    return () => {
      // 这一块本来就没有入口（没注入灯箱 / 链接图 / 没有 src）：没有监听可摘。
      // **不是**"忘了写"。
    };
  }

  const image = builtImage(built);
  const button = builtZoom(built);
  const src = target.attrs['src'] ?? '';
  const alt = target.attrs['alt'] ?? '';

  const onClick = (): void => {
    lightbox.open({ src, alt });
  };

  image.addEventListener('click', onClick);
  button.addEventListener('click', onClick);

  return () => {
    image.removeEventListener('click', onClick);
    button.removeEventListener('click', onClick);
  };
}

/**
 * 从刚建出来的 `figure` 元素里取出那张 `<img>`。
 *
 * **只有裸图片才走得到这里**（链接图的 `figureLightboxImage` 返回 `null`），
 * 所以"第一个子节点就是 img"这条不变量够用 —— 它来自 `figureNode`：
 * 那边永远把 img（或包着它的 `a`）摆在第一位。
 *
 * 取不到就当场炸，而不是把监听挂到别的子节点上：挂到 `figcaption` 上的症状是
 * "点图注反而弹出灯箱、点图没反应"—— 一个看起来像交互设计的 bug。
 */
function builtImage(built: Element): Element {
  const first = built.children[0];
  if (first === undefined || first.tagName.toLowerCase() !== 'img') {
    throw new Error(
      'figure 的第一个子节点不是 <img> —— 与 figureNode 摆子节点的顺序分叉了' +
        '（灯箱触发器只能装在图上）。',
    );
  }
  return first;
}

/**
 * 从刚建出来的 `figure` 元素里取出那颗**放大按钮**。
 *
 * 与 `builtImage()` 同款：取不到就当场炸。⚠️ 这里炸的是**真缺口** ——
 * "按钮建了却没接线"的症状是"Tab 到一个按不动的按钮"，那是肉眼最容易漏过的
 * 一种失败（界面上它长得完全正常，只是按下去什么都不发生）。
 *
 * 按属性找而不是按下标找：按钮在 `[img, button, figcaption]` 里是第二位，
 * 但那个下标是 `figureNode` 的内部安排 —— 照抄一份到这里就是第二份判据。
 */
function builtZoom(built: Element): Element {
  for (let i = 0; i < built.children.length; i += 1) {
    const child = built.children[i];
    // ⚠️ 替身 DOM 的 `children` 建模的是 `childNodes`（**含文本节点**），
    // 真 DOM 的 `children` 只有元素 ⇒ 先按 `nodeType` 收窄，两边才是同一个口径。
    if (child === undefined || child.nodeType !== 1) {
      continue;
    }
    if (child.getAttribute(IMAGE_ZOOM_ATTR) === IMAGE_ZOOM_OPEN) {
      return child;
    }
  }
  throw new Error(
    'figure 里没有放大按钮 —— `entryFor()` 说这一块能放大、`figureNode` 却没建按钮' +
      '（两处判据分叉了；键盘用户会"打不开灯箱"而没有任何报错）。',
  );
}

/** 唯一的元素子节点；还有**非空白文本**或第二个元素就是 `null`。 */
function soleElementChild(node: ElementNode): ElementNode | null {
  let found: ElementNode | null = null;

  for (const child of node.children) {
    if (isElement(child)) {
      if (found !== null) {
        return null;
      }
      found = child;
      continue;
    }
    if (child.text.trim() !== '') {
      return null;
    }
  }

  return found;
}
