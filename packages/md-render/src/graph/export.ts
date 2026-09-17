/**
 * 图块**导出**的纯数据层 —— 文件名、MIME、倍率。
 *
 * ## 为什么连"文件名"都单独成一层
 *
 * 因为它是导出这条路上**唯一可确定断言**的东西。真机上"点了导出按钮之后浏览器
 * 存下来的文件对不对"要一个人去看（而且每个 WebView 的下载行为都不一样），
 * 而"文件名长什么样、扩展名与格式对不对、时间戳补不补零"是纯函数 —— 裸 Node
 * 里就能锁死。
 *
 * 这与 `graph/view-box.ts` / `graph/zoom.ts` 是同一条口径：**先把能纯数据化的
 * 那部分抽出来测掉**，剩下的接线薄到"看一眼就知道对不对"。
 *
 * ## 时间戳为什么要注入
 *
 * `graphExportFilename(format, at)` 的 `at` 是参数而不是 `new Date()`：后者会让
 * 这个函数**不可测**（每次调用的结果都不同，只能断言"大概长这样"）。注入之后
 * 断言是逐字符的，而调用方那边仍然是一句 `new Date()`。
 *
 * ## 为什么 PNG 的倍率是 2（而 SVG 是 1）
 *
 * `docs/02` §4.5 的工具条写的就是"导出 PNG **2x**"：位图导出按 1x 在高分屏上
 * 会明显发虚，而 2x 是"看起来清晰"与"文件不至于大得离谱"之间那个常用的折中。
 * SVG 是矢量的，倍率对它没有意义 —— 写成 `1` 是为了让这张表**每个格式都有值**，
 * 而不是靠 `undefined` 表达"不适用"（那会让调用方多一个分支）。
 */

/**
 * 支持的导出格式。**顺序就是工具条上按钮的顺序**（`docs/02` §4.5：
 * `[ 导出 SVG ] [ 导出 PNG 2x ]`）—— `viewer.ts` 的 `buildBar` 直接遍历它建按钮。
 *
 * ⚠️ 这里**刻意不按字典序**。T8d 的第一版是 `['png','svg']`（理由抄的是
 * `GRAPH_ENGINES` 那张表："顺序不该影响判据"），但那是**另一张表**的口径：
 * 引擎表只是枚举，没有人按它建界面；而这张表的顺序**看得见**，于是"顺序无所谓"
 * 这句话在这里是错的。定成矢量在前，是因为它无损、瞬时（不需要光栅化），
 * 而 PNG 2x 要开画布 + 解码 + `toBlob`，是那条慢路。
 */
export const GRAPH_EXPORT_FORMATS = ['svg', 'png'] as const;

export type GraphExportFormat = (typeof GRAPH_EXPORT_FORMATS)[number];

/** 每种格式的 MIME。`Blob` 的构造参数与下载属性都要用它。 */
export const GRAPH_EXPORT_MIME: Record<GraphExportFormat, string> = {
  svg: 'image/svg+xml',
  png: 'image/png',
};

/** 每种格式的导出倍率（见文件头：PNG 2x 是 §4.5 的口径）。 */
export const GRAPH_EXPORT_SCALE: Record<GraphExportFormat, number> = {
  svg: 1,
  png: 2,
};

/**
 * 导出文件名的前缀。
 *
 * 带产品名而不是"graph-…"：用户下载目录里躺着几十个文件时，
 * 前缀是唯一能一眼看出"这是谁导出的"的东西。
 */
export const GRAPH_EXPORT_PREFIX = 'markdownbuddy-graph-';

/** 补零到两位。 */
function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/**
 * 导出文件名：`markdownbuddy-graph-<yyyyMMdd-HHmmss>.<格式>`。
 *
 * 用**本地时间**而不是 UTC：文件名是给人看的，而用户脑子里的"刚才"是本地的。
 * 秒级时间戳是为了同一次会话里连导几张图不互相覆盖 —— 浏览器遇到重名会自动
 * 加 `(1)`，但那是"用户看到 (1) 才知道自己覆盖过"的那种补救。
 */
export function graphExportFilename(format: GraphExportFormat, at: Date): string {
  const stamp =
    `${at.getFullYear()}${pad(at.getMonth() + 1)}${pad(at.getDate())}` +
    `-${pad(at.getHours())}${pad(at.getMinutes())}${pad(at.getSeconds())}`;
  return `${GRAPH_EXPORT_PREFIX}${stamp}.${format}`;
}

/**
 * 位图导出的**画布尺寸** = 固有尺寸 × 倍率。
 *
 * ## 为什么要在这里算，而不是留给宿主
 *
 * 因为"乘不乘倍率"是一个**会静默错**的地方：宿主忘了乘，导出就是 1x —— 文件能打开、
 * 图也在，只是在高分屏上发虚。没有人会为此报 bug（用户只会觉得"导出的图不太清楚"）。
 * 放在这一层之后，它是纯函数、有断言，而宿主那边只剩"按这个尺寸开画布"。
 *
 * ## 取整口径与 `graph/viewport.ts` **逐字一致**：先取整，再判可用
 *
 * 反过来的话，`0.4` 会通过判据然后被取整成 0 —— 而 `canvas.width = 0` 在真机上
 * 会让 `toBlob` 交回 `null`（或者抛），表现是"点导出没反应"。
 *
 * ## `content` 是 0 时不编造尺寸
 *
 * 产物没有 `viewBox` 时（`readViewBox` 交回 `null`，`paint.ts` 那边给 `{0,0}`），
 * 这里得到的是 1×1 —— 一张几乎空的图。那**正是**事实：这张图没有固有尺寸，
 * 导出它本来就得不到有意义的东西。编一个 800×360 只会让用户以为导出成功了。
 */
export function graphRasterSize(
  content: { readonly width: number; readonly height: number },
  scale: number,
): { readonly width: number; readonly height: number } {
  const extent = (value: number): number => {
    const scaled = Number.isFinite(value) ? value * scale : 0;
    return Math.max(1, Math.round(scaled));
  };
  return { width: extent(content.width), height: extent(content.height) };
}

/**
 * 一次导出请求 —— **宿主（应用层）要的全部东西**。
 *
 * ## 为什么连 `scale` / `raster` / `filename` 都预先算好
 *
 * 因为它们是纯数据，而宿主那边（`apps/desktop/src/reading/graphExport.ts`）的活是
 * "把这份东西变成一个下载"—— 它**不该**再算一遍。第二份口径分叉的症状都是静默的：
 * 文件名分叉 ⇒ 两个入口导出的名字不一样（没人会去比对）；倍率分叉 ⇒ 导出是 1x
 * （见 `graphRasterSize` 的注）。
 *
 * ## `svg` 是字符串，不是节点
 *
 * 与 `GraphViewerPayload.svg` 同一条硬约定：节点会被 `append` **移走**。
 * 导出这条路更要守它 —— 导出的动作可能发生在图还挂在舞台上时。
 */
export interface GraphExportRequest {
  readonly format: GraphExportFormat;
  /** 产物的**原始字符串**。PNG 那条路会把它塞进 data URL 交给解码器。 */
  readonly svg: string;
  /** 内容的固有尺寸（`readViewBox` 的产物）。 */
  readonly content: { readonly width: number; readonly height: number };
  /** 位图倍率；矢量格式是 1。 */
  readonly scale: number;
  /** 位图要开的画布尺寸（**已按倍率算好**，见 `graphRasterSize`）。 */
  readonly raster: { readonly width: number; readonly height: number };
  /** 已经算好的下载文件名。 */
  readonly filename: string;
}

/** 把"哪张图 + 哪种格式 + 什么时候"拼成一份导出请求。 */
export function graphExportRequest(
  payload: { readonly svg: string; readonly content: { readonly width: number; readonly height: number } },
  format: GraphExportFormat,
  at: Date,
): GraphExportRequest {
  const scale = GRAPH_EXPORT_SCALE[format];
  return {
    format,
    svg: payload.svg,
    content: payload.content,
    scale,
    raster: graphRasterSize(payload.content, scale),
    filename: graphExportFilename(format, at),
  };
}
