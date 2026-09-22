/**
 * 实施方案 §6.3 那九项性能门槛的**唯一真源**。
 *
 * ## 为什么要有这份表
 *
 * §6.3 是四条验收里**唯一一条以数字写成**的（其余三条是"零 P0/P1"那种人工审计）。
 * 但在这份表出现之前，它的处境是这样的：
 *
 * * `tests/perf/` 里只有**两项**微基准（解析 + 建树、表格排序），九项里的另外七项
 *   **一条自动化判据都没有**；
 * * 而这七项里有些**根本不可能在裸 Node 里量**（要渲染进程 / 要打包后的二进制）。
 *   这个事实此前只存在于几份 `docs/*.md` 的散文里 —— 于是"没量"与"量不了"
 *   在仓库里长得一模一样：**都没有脚本**。
 *
 * 这份表把两者分开。每一项都带一个 `where`：
 *
 * ⚠️ **覆盖进度**（会过时，所以带日期）：截至 **T12b**（2026-09-21）九项里
 * **五项**有替代指标（`parse-1mb` / `sort-1000` / `parse-10mb` /
 * `viewport-frame-10mb` / `frontend-assets`），**四项**没有
 * （`input-latency` / `mermaid-30-nodes` / `cold-start` / `idle-memory`）。
 *
 * ⚠️ **"有代理" ≠ "条款被覆盖了"**：五项里有**四项**量的是 `lower` 或
 * `necessary` —— 也就是说条款本身仍然要真机，代理只是"超标就必然出事"的那半截。
 * 别把这张表的进度读成验收进度。
 *
 * | `where` | 含义 | 例 |
 * |---|---|---|
 * | `node` | 裸 Node 里就能**如实**量（纯计算，不含布局与绘制） | 1000 行表格排序 |
 * | `browser` | 要真渲染进程 / Web Worker（Playwright、`requestAnimationFrame`） | 首屏、帧率、输入延迟 |
 * | `native` | 要打包后的**二进制**在真机上跑 | 冷启动、空闲内存 |
 * | `build` | 要三平台的**构建产物** | 安装包体积 |
 *
 * ⚠️ **`where: 'node'` 只说明"能在裸 Node 里量"，不说明"量的就是条款里的那个东西"。**
 * 首屏 300ms 里真正的大头是样式计算与布局，`parse.bench.mjs` 量的只是它前面那一段。
 * 所以每一项还带一个 `proxy` —— 指向 `PROXIES` 里**我们真的在量**的那个替代指标，
 * 并且那个替代指标必须自己写清"它上界还是下界、它保不住什么"。
 *
 * ## 这份表被谁用
 *
 * * `tests/perf/metrics.test.mjs` —— 钉住"恰好九项、id 冻结、字段齐、proxy 指向存在"
 * * `tests/perf/regression.mjs` —— 回归门禁按 `PROXIES` 里标了 `hard` 的项判红
 * * `docs/04` §3 的 T12a 小节与 §2.3 的账本 —— **需要真机的项从这里取，不另抄一份**
 *
 * ## 为什么把"缺什么"也写进表里
 *
 * 因为"这项要真机"是一句**没有信息量**的话。有信息量的是"缺哪一件具体的东西"：
 * 缺 Playwright trace 的采集脚本？缺一份 10MB 语料？缺打包流水线？
 * 写清楚了，下一批的人才知道自己是**能补**还是**只能等**。
 *
 * ## ⚠️ 第 3 层判据（比值回归）的**有效范围** —— 实测过，别当成恒真
 *
 * `regression.mjs` 的第 3 层是"同机同 Node 下比值超 15% 即红"。它有两个前提，
 * 都是 2026-09-21 在 Apple M4 / darwin-arm64 / Node 22 上**实测**出来的：
 *
 * 1. **机器要安静。** 安静时两个 Node 代理的跨进程极差：
 *    `parse-1mb` 79.3–85.5ms（**7.6%**）、`sort-1000` 0.1765–0.1854ms（**4.8%**）
 *    ⇒ 15% 容差有约 2 倍余量，判据有牙。
 * 2. **一旦机器上有别的重活，这层判据必然误报。** 实测：4 个燃烧进程下
 *    `parse-1mb` 从 84ms 涨到 **117ms（+39%）**，`sort-1000` 同向涨 20%
 *    —— 代码一个字没改。**单次结果区分不了"代码变慢"与"机器被占"。**
 *
 * 所以正确用法是**红了两遍才算回归**（`regression.mjs` 的红路径会把这条打印出来）。
 * 谁要是把这条门禁接进 CI 却不重跑，它就一定会被 `|| true` 掉 ——
 * 那正是 `regression.mjs` 文件头警告的那个结局。
 *
 * ⚠️ 顺带记一个**被否掉**的方案（省得下一个人重做）：想用"同进程标定量"把
 * 机器漂移除掉。实测不成立 —— 纯整数标定量在负载下只涨 1.09–1.43×，
 * 而访存密集的解析涨 1.39–1.56×（**敏感度不同，除不干净**）；
 * profile 对齐的"建树"标定量单次只有 4.5ms、且三次重复是 20.1/11.3/7.2ms
 * （那是 **JIT 预热**，不是机器状态）。要做对得先解决预热与取样，
 * 那是**独立一批**的活，不是能顺手加的。
 */

// ---------------------------------------------------------------------------
// where：能不能在裸 Node 里量（**结构性事实**，不随批次变化）
// ---------------------------------------------------------------------------

export const WHERE = {
  /** 纯计算，裸 Node 如实量。 */
  NODE: 'node',
  /** 要真渲染进程 / Web Worker。 */
  BROWSER: 'browser',
  /** 要打包后的二进制在真机上跑。 */
  NATIVE: 'native',
  /** 要三平台构建产物。 */
  BUILD: 'build',
};

/**
 * §6.3 的九项。**`scenario` 与 `measurement` 逐字抄自 `docs/02-实施方案.md` 的那张表**
 * —— 抄错一个字，"验收条款"就成了我们自己编的东西。
 *
 * 字段：
 *
 * * `id` —— 稳定标识（会进基线存档，**改它等于让历史基线全部失效**）
 * * `budget` / `unit` / `direction` —— 门槛。`direction: 'max'` 是"不许超过"，
 *   `'min'` 是"不许低于"（只有帧率是后者）
 * * `budgetNote` —— 门槛那一格里的**限定语**（§6.3 里只有 Mermaid 那项有：
 *   「< 100ms（Worker 内）」）。⚠️ 抄表时最容易把它并进隔壁的"测量方式"格 ——
 *   实测撞过一次，所以单独一个字段 + 一条用例钉住。
 * * `where` —— 见上
 * * `proxy` —— `PROXIES` 里的 id，或 `null`（今天连替代指标都还没有）
 * * `blockedBy` —— `where !== 'node'` 时**具体缺什么**；`where === 'node'` 时为 `null`
 */
export const METRICS = [
  {
    id: 'first-screen-1mb',
    scenario: '1MB / 2万行 首屏渲染',
    budget: 300,
    unit: 'ms',
    direction: 'max',
    measurement: 'Playwright trace，CI 上跑',
    budgetNote: null,
    where: WHERE.BROWSER,
    proxy: 'parse-1mb',
    blockedBy: '缺 Playwright trace 采集脚本（要真渲染进程；本仓无 .test.tsx、无 e2e 目录）',
  },
  {
    id: 'open-10mb',
    scenario: '10MB 文档打开',
    budget: 1500,
    unit: 'ms',
    direction: 'max',
    measurement: '同上',
    budgetNote: null,
    where: WHERE.BROWSER,
    proxy: 'parse-10mb',
    blockedBy: '缺 Playwright trace 采集脚本（要真渲染进程；本仓无 .test.tsx、无 e2e 目录）。' +
      '10MB 语料已不再是缺口 —— T12b 补了 `corpus.mjs` 的 `makeTenMbDocument()`',
  },
  {
    id: 'scroll-fps-10mb',
    scenario: '滚动帧率（10MB）',
    budget: 55,
    unit: 'fps',
    direction: 'min',
    measurement: '长任务 + 帧间隔采样',
    budgetNote: null,
    where: WHERE.BROWSER,
    proxy: 'viewport-frame-10mb',
    blockedBy: '缺帧间隔采样（要 `requestAnimationFrame` + 真 10MB 文档）。' +
      '一帧里的**纯计算**那一半已由 `ten-mb.bench.mjs` 量到；缺的是 DOM 那一半',
  },
  {
    id: 'input-latency',
    scenario: '输入延迟',
    budget: 16,
    unit: 'ms',
    direction: 'max',
    measurement: '合成输入事件到 paint',
    budgetNote: null,
    where: WHERE.BROWSER,
    proxy: null,
    blockedBy: '缺合成输入事件（`Input.dispatchKeyEvent`）+ paint 时刻采集',
  },
  {
    id: 'sort-1000-rows',
    scenario: '1000 行表格排序',
    budget: 50,
    unit: 'ms',
    direction: 'max',
    measurement: '微基准',
    budgetNote: null,
    where: WHERE.NODE,
    proxy: 'sort-1000',
    blockedBy: null,
  },
  {
    id: 'mermaid-30-nodes',
    scenario: 'Mermaid 30 节点渲染',
    budget: 100,
    unit: 'ms',
    direction: 'max',
    measurement: '微基准',
    // ⚠️ §6.3 那一格写的是「< 100ms（Worker 内）」—— 「（Worker 内）」是**门槛的限定**，
    // 不是测量方式（测量方式那一格只有"微基准"三个字）。抄表时最容易把它并进隔壁格。
    budgetNote: 'Worker 内',
    where: WHERE.BROWSER,
    proxy: null,
    blockedBy: 'mermaid 要真 `document`（`graph/mermaid.ts` 文件头写明了这一点，所以引擎是注入的）⇒ 要在真 Web Worker 里量',
  },
  {
    id: 'cold-start',
    scenario: '冷启动',
    budget: 500,
    unit: 'ms',
    direction: 'max',
    measurement: '原生计时',
    budgetNote: null,
    where: WHERE.NATIVE,
    proxy: null,
    blockedBy: '缺打包后的二进制（`src-tauri/target/` 不在仓库里，fresh clone 没有）',
  },
  {
    id: 'installer-size',
    scenario: '安装包体积',
    budget: 15,
    unit: 'MB',
    direction: 'max',
    measurement: '构建产物测量',
    budgetNote: null,
    where: WHERE.BUILD,
    proxy: 'frontend-assets',
    blockedBy: '缺三平台打包流水线（要 Windows / macOS / Linux 各自的安装包）',
  },
  {
    id: 'idle-memory',
    scenario: '空闲内存',
    budget: 120,
    unit: 'MB',
    direction: 'max',
    measurement: '系统监控',
    budgetNote: null,
    where: WHERE.NATIVE,
    proxy: null,
    blockedBy: '缺打包后的二进制 + 系统级内存采样',
  },
];

/**
 * 我们**真的在量**的替代指标。
 *
 * ⚠️ 每一项都必须写清 `bounds` —— 它给的是条款的**上界**还是**下界**。
 * 不写清的话，"解析 90ms"这种数字会被人当成"首屏 90ms"用，
 * 而那正是 `parse.bench.mjs` 文件头反复警告的那件事。
 *
 * 字段：
 *
 * * `script` —— 产出它的脚本（相对仓库根）
 * * `bounds` —— `'lower'`：条款的真实值**不会低于**它（所以它超标 ⇒ 条款必然超标）；
 *   `'necessary'`：它是条款成立的**必要条件**（它超标 ⇒ 条款必然不成立，但反过来不成立）
 * * `hard` —— 有没有会抛错的断言（`false` ⇒ 只报不判，理由写在 `softReason`）
 * * `softReason` —— `hard: false` 时为什么只报不判
 * * `reproducibility` —— **只在 `.bench.mjs` 产出的项上有**：它进比值比较，
 *   所以必须写清"同一份代码跑两遍能差多少"。这是**文档字段**（不是判据），
 *   但 `metrics.test.mjs` 会钉住它必须存在且必须带一个百分数 ——
 *   否则下一个人会以为"基线一比就准"。数字与测法见文件头的实测段。
 */
export const PROXIES = [
  {
    id: 'parse-1mb',
    metricId: 'first-screen-1mb',
    label: '1MB / 2 万行的解析 + 建树（首屏里唯一能在裸 Node 如实量的那一段）',
    script: 'tests/perf/parse.bench.mjs',
    bounds: 'lower',
    hard: true,
    softReason: null,
    reproducibility: '安静机器 79.3–85.5ms（极差 7.6%）；有重活时实测涨到 +39%',
  },
  {
    id: 'sort-1000',
    metricId: 'sort-1000-rows',
    label: '1000 行排序的纯计算（点表头时用户等的那一段的纯计算部分）',
    script: 'tests/perf/sort.bench.mjs',
    bounds: 'lower',
    hard: true,
    softReason: null,
    reproducibility: '安静机器 0.1765–0.1854ms（极差 4.8%）；有重活时同向涨 ~20%',
  },
  {
    id: 'parse-10mb',
    metricId: 'open-10mb',
    label: '10MB / 20 万行 / 6 万块的解析 + 建树 + 逐块估算（打开文档的**纯计算下界**）',
    script: 'tests/perf/ten-mb.bench.mjs',
    bounds: 'lower',
    hard: true,
    softReason: null,
    reproducibility: '安静机器 p50 859.1 / 870.0 / 832.6ms（三次独立进程，极差 4.5%）',
  },
  {
    id: 'viewport-frame-10mb',
    metricId: 'scroll-fps-10mb',
    // ⚠️ `necessary` 而不是 `lower`，理由不是"它更保守"而是**方向不同**：
    // 纯计算是帧率成立的**必要条件**（它要是超了 18.2ms 的帧预算，55fps 必然不可能），
    // 但**它小不代表能到 55fps** —— 一帧里还有建 DOM / 样式 / 布局 / 绘制。
    // 写 `lower` 会把"纯计算 10µs"读成"帧率至少 55fps"，那是两件不同的事。
    label: '一帧里的**纯计算**（两遍 computeViewport + planMount + 实测回填 + 写 spacer）',
    script: 'tests/perf/ten-mb.bench.mjs',
    bounds: 'necessary',
    hard: true,
    softReason: null,
    reproducibility: '安静机器 p50 10.67 / 10.58 / 10.58µs（三次独立进程，极差 0.8%）',
  },
  {
    id: 'frontend-assets',
    metricId: 'installer-size',
    label: '会进安装包的前端资源（`apps/desktop/dist` 去掉调试产物）',
    script: 'tests/perf/bundle-size.mjs',
    bounds: 'necessary',
    hard: true,
    softReason: null,
  },
];

/** 按 id 取一项条款。取不到就抛 —— 静默返回 `undefined` 会让调用方一路绿下去。 */
export function metricById(id) {
  const found = METRICS.find((metric) => metric.id === id);
  if (found === undefined) {
    throw new Error(`没有这条性能条款：${id}（现有：${METRICS.map((m) => m.id).join(' / ')}）`);
  }
  return found;
}

/** 按 id 取一个替代指标。取不到就抛（同上）。 */
export function proxyById(id) {
  const found = PROXIES.find((proxy) => proxy.id === id);
  if (found === undefined) {
    throw new Error(`没有这个替代指标：${id}（现有：${PROXIES.map((p) => p.id).join(' / ')}）`);
  }
  return found;
}

/** 能在裸 Node 里如实量的那几项。 */
export function nodeMeasurable() {
  return METRICS.filter((metric) => metric.where === WHERE.NODE);
}

/**
 * 今天**连替代指标都还没有**的条款 —— 也就是"必须去真机上量，且还没有任何抓手"的那批。
 *
 * 这不是一个"错误"清单，是**待办清单**：它会在 `docs/04` §2.3 里逐条出现。
 * 单独导出来是为了让用例能钉住"这个集合不许悄悄变大"——
 * 悄悄多一项意味着有人把一个能在本机量的条款划走了。
 */
export function withoutProxy() {
  return METRICS.filter((metric) => metric.proxy === null);
}
