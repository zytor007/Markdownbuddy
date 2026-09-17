/**
 * 测试用的**全局桩** —— 本目录下几个测试文件共用的那一小撮"往 `globalThis` 上装东西"。
 *
 * ## 为什么单独有一个模块
 *
 * 三个测试文件要装同一批全局（`matchMedia` 有两个消费者、`DOMParser` 也有两个），
 * 而各写一份的代价不是"多几行"，是**还原路径会分叉**：一份用
 * `Reflect.deleteProperty`、另一份写回 `undefined`，于是"跑完这组用例之后
 * `globalThis` 是不是干净的"就取决于你恰好跑了哪个文件。
 *
 * 今天这类污染看不见 —— `node --test` 的 glob（`src/` 下所有 `*.test.ts`）给
 * **每个文件**起独立进程。
 * 而它的坏处恰恰在"看不见"：等到某个文件改成同进程串跑（或者将来加一个总入口），
 * 症状会是"莫名其妙的红"，而且红在**另一个**文件里。
 *
 * 与 `md-render` 的 `fake-dom.ts` 同一个立场（工作约定 7：测试替身与实现都只能有
 * 一份真源）。那一份是**完整替身**，这一份只是**全局开关**，但"只能有一份"的
 * 理由是一样的。
 *
 * ## 它不进产物
 *
 * 文件名不含 `.test.`，所以上面那个 glob 不会把它当用例文件（否则它会被"跑"一遍、
 * 一条用例都没有）；也没有任何生产模块 import 它，所以 `vite build` 里没有它。
 * 放在 `src/` 下是为了让 `pnpm check` 一起类型检查它 —— `tools/` 下的文件不在
 * tsconfig 的 include 里。
 */

/** 一次全局桩的句柄。 */
export interface GlobalStub {
  /**
   * 还原。**幂等** —— 用例里 `finally` 与 `t.after` 都可能调它，
   * 而"还原两次"的第二次必须是无害的（否则第二条路径反而会污染）。
   */
  restore(): void;
}

/**
 * 往 `globalThis` 上装一个成员，交回还原句柄。
 *
 * `value === undefined` 走的是**摘掉**而不是"设成 undefined"：`mediaQueryMatches`
 * 那类代码判的是 `typeof … !== 'function'`（两种都能过），但"这个全局本来不存在"
 * 与"存在且是 undefined"在 `Object.keys(globalThis)` 上是不一样的 ——
 * 而我们要还原的是**原状**，不是"一个等效的状态"。
 */
export function stubGlobal(name: string, value: unknown): GlobalStub {
  // `as unknown as` 而不是直接 cast：`typeof globalThis` 与索引签名类型不可直接比较，
  // 这是**形式**转换（真机上也确实能按名字索引 —— 全局对象就是普通对象）。
  const target = globalThis as unknown as Record<string, unknown>;
  const had = Object.prototype.hasOwnProperty.call(target, name);
  const original = target[name];

  if (value === undefined) {
    Reflect.deleteProperty(target, name);
  } else {
    target[name] = value;
  }

  let restored = false;
  return {
    restore(): void {
      if (restored) {
        return;
      }
      restored = true;
      if (had) {
        target[name] = original;
      } else {
        Reflect.deleteProperty(target, name);
      }
    },
  };
}

/**
 * 临时摘掉一个全局。
 *
 * 用来验"取不到时怎么办"那类判据 —— 它们才是这段代码存在的理由
 * （`media.ts` 头注："取不到就返回 `false`，那是安全的那一侧"），
 * 而在装了桩的环境里那条路径**根本走不到**。
 */
export function removeGlobal(name: string): GlobalStub {
  return stubGlobal(name, undefined);
}

/** `matchMedia` 桩的句柄。 */
export interface MatchMediaStub extends GlobalStub {
  /**
   * 收到过的查询串，按调用顺序。
   *
   * 记它不是为了好看：`resolveGraphTheme` 与 Viewer 的"减少动态效果"各只问**一条**
   * 查询，而问错了哪一条（比如把 `prefers-color-scheme` 写成 `prefers-contrast`）
   * 在行为上没有任何区别 —— 两条都返回 `{ matches: false }`，都得到"浅色"。
   * 只有把查询串本身断言出来，写错才会红。
   */
  readonly queries: readonly string[];
  /**
   * 改匹配值，并**通知所有订阅者**。真机上系统配色变化走的就是这条路。
   *
   * 桩没有系统，所以不调它的话，"订阅了系统配色"这件事在测试里收不到任何东西 ——
   * 那条路径只能靠它驱动。
   *
   * ⚠️ 订阅表是**跨查询共用**的（今天两处调用各问一条、且互不重叠），
   * 所以同时订两条时它会把两条一起通知。真要验"只通知匹配的那条"，
   * 得换成按查询分表 —— 今天没有那个需求，写出来只是多一条没人走的路。
   */
  setMatches(next: boolean): void;
}

/**
 * 给 `matchMedia` 打桩。
 *
 * 实现生产代码真正读的那几个成员：`matches`（`mediaQueryMatches`）与
 * `addEventListener` / `removeEventListener`（`watchMediaQuery`）——
 * 与替身 DOM 同一个口径：桩实现用到的那几个，其余让它在真机上自然露出来。
 */
export function stubMatchMedia(matches: boolean): MatchMediaStub {
  const queries: string[] = [];
  const listeners = new Set<(event: { readonly matches: boolean }) => void>();
  let current = matches;

  const stub = stubGlobal('matchMedia', (query: string) => {
    queries.push(query);
    return {
      // 取值器：`current` 变了之后同一个列表对象要如实报出新值（真机也是这样）。
      get matches(): boolean {
        return current;
      },
      addEventListener(type: string, listener: (event: { readonly matches: boolean }) => void): void {
        if (type === 'change') {
          listeners.add(listener);
        }
      },
      removeEventListener(type: string, listener: (event: { readonly matches: boolean }) => void): void {
        if (type === 'change') {
          listeners.delete(listener);
        }
      },
    };
  });

  return {
    restore: stub.restore,
    queries,
    setMatches(next) {
      current = next;
      for (const listener of [...listeners]) {
        listener({ matches: next });
      }
    },
  };
}

/** 一次 `observe` 调用：观察了谁、带了什么选项。 */
export interface MutationObservation {
  readonly target: unknown;
  readonly options: unknown;
}

/** `MutationObserver` 桩的句柄。 */
export interface MutationObserverStub extends GlobalStub {
  /** 叫醒所有还活着的观察器一次（真机上属性变化由浏览器调）。 */
  fire(): void;
  /** 被 `observe` 观察过的目标，按调用顺序。 */
  readonly targets: readonly unknown[];
  /**
   * 每一次 `observe` 的**选项**（含 `attributeFilter`）。
   *
   * 单独记它是因为"观察到了"与"按对的过滤条件观察"是**两件事**，而后者错掉
   * 完全没有症状：`attributeFilter` 写错一个字符串，观察器**永远**不会被叫醒
   * —— 主题变了图还是旧配色，而 `observe` 明明调过了。
   * （替身没有真实的 DOM 变更通知机制，过滤是浏览器做的，所以只能靠记。）
   */
  readonly observations: readonly MutationObservation[];
  /** `disconnect()` 被调过几次。 */
  readonly disconnects: number;
}

/**
 * 给 `MutationObserver` 打桩。
 *
 * 回调**不收参数**：我们要验的是"变化被听见了、并且推了新值"，而不是"变了什么"
 * （判据全在被调用的那个函数里）。桩多给一份 `mutations` 只会多一条没人读的数据。
 */
export function stubMutationObserver(): MutationObserverStub {
  const live = new Set<() => void>();
  const targets: unknown[] = [];
  const observations: MutationObservation[] = [];
  let disconnects = 0;

  class Fake {
    readonly handler: () => void;

    constructor(callback: () => void) {
      this.handler = callback;
      live.add(callback);
    }

    observe(target: unknown, options?: unknown): void {
      targets.push(target);
      observations.push({ target, options });
    }

    disconnect(): void {
      disconnects += 1;
      live.delete(this.handler);
    }
  }

  const stub = stubGlobal('MutationObserver', Fake);
  return {
    restore: stub.restore,
    targets,
    observations,
    get disconnects(): number {
      return disconnects;
    },
    fire() {
      for (const callback of [...live]) {
        callback();
      }
    },
  };
}

/**
 * 给 `DOMParser` 打桩。
 *
 * ⚠️ Node 里**没有**这个全局（它是浏览器 API），所以应用侧那份 `parseSvg`
 * （`svg.ts`，第八条 DOM 边界的真实现）在测试里只能靠桩跑起来。
 *
 * `produce` **每次解析时被调用**，交回"解析出来的那个文档"—— 于是"解析失败"
 * （文档里带 `parsererror`）与"根不是 `svg`"这两条路径都能造出来，而它们正是
 * `parseSvg` 要判的东西。
 */
export function stubDomParser(produce: () => unknown): GlobalStub {
  return stubGlobal(
    'DOMParser',
    class {
      parseFromString(): unknown {
        return produce();
      }
    },
  );
}

/**
 * 造一个"解析成功"的文档桩：`parseSvg` 用到的那三个成员。
 *
 * `root` 由调用方给 —— 它必须是**目标文档造出来的元素**（`fakeElement(fake, 'svg')`），
 * 否则下面那句 `doc.importNode(root, true)` 拿到的就不是替身节点，
 * "舞台里挂着那张图"这条断言也就无从谈起。
 */
export function parsedSvgDocument(root: unknown): unknown {
  return {
    getElementsByTagName: (): readonly unknown[] => [],
    documentElement: root,
  };
}

// ---------------------------------------------------------------------------
// 下载（`graphExport.ts` 的 `downloadGraphBlob`）
// ---------------------------------------------------------------------------

/** 桩造出来的那个 `<a download>`。 */
export interface DownloadAnchor {
  /** 下载地址 —— 就是 `createObjectURL` 交回的那个。 */
  href: string;
  /** 存成什么文件名。 */
  download: string;
  rel: string;
  /** 只实现 `display` 一项：生产代码写的是 `style.display = 'none'`。 */
  readonly style: { display: string };
  /** 被 `click()` 过几次。 */
  readonly clicks: number;
  click(): void;
  remove(): void;
}

/**
 * 桩造出来的下载地址的**模块级**序号。
 *
 * 见 `stubDownload` 里那句注：它必须跨用例唯一，否则"上一条用例的定时器飘到下一条"
 * 这种泄漏会被"两边的地址都是 `blob:stub/0`"掩盖掉。
 */
let addressSeq = 0;

/** 一次下载留下的全部痕迹。 */
export interface DownloadStub extends GlobalStub {
  /** 造出来的锚，按顺序。 */
  readonly anchors: readonly DownloadAnchor[];
  /** `createObjectURL` 交回的地址，按顺序。 */
  readonly created: readonly string[];
  /** `revokeObjectURL` 收到的地址，按顺序。 */
  readonly revoked: readonly string[];
  /** 地址 → 当初传进来的那个 blob。用来断言 MIME。 */
  blobAt(url: string): Blob | undefined;
  /** 此刻挂在 `body` 上的锚有几个。 */
  readonly attached: number;
}

/**
 * 给 `document` 与 `URL` 打桩，只为**下载**这一件事。
 *
 * ## 为什么不用 `md-render` 的替身 DOM
 *
 * 那一份是**完整替身**，而它的 `style` 是**冻上**的（只允许 `height` / `minHeight`
 * / `transform`，写别的当场抛 —— 见 `FakeStyle`）。`downloadGraphBlob` 要写
 * `style.display`，也要 `anchor.click()`（替身元素没有这个方法，替身把点击做成
 * `fake.click(target)`）。为了应用层的一条判据去给渲染核心的替身加两个成员，
 * 是把代价放错了地方 —— 而这一份桩只有**一个**消费者、三个成员。
 *
 * ## 为什么非要测它
 *
 * 因为它有一处**会静默错**的时序：`URL.revokeObjectURL` 不能在 `click()` 之后
 * 立刻调 —— 那一刻浏览器可能还没开始读那个地址，结果是**一个 0 字节的文件**，
 * 而下载动作本身"成功了"（文件名、进度条、完成提示都正常）。这条判据只有在
 * 能看见"什么时候收的"时才存在。
 */
export function stubDownload(): DownloadStub {
  const anchors: DownloadAnchor[] = [];
  const created: string[] = [];
  const revoked: string[] = [];
  const blobs = new Map<string, Blob>();
  const attached = new Set<DownloadAnchor>();

  const url = {
    createObjectURL(blob: Blob): string {
      // ⚠️ 地址用**模块级**计数器，不是每次打桩从 0 数。
      //
      // 从 0 数的话，两个用例各自的第一个地址都是 `blob:stub/0` —— 于是
      // "上一条用例排的定时器飘到下一条里、把地址收到了这一条的桩上"这种
      // 跨用例泄漏**看起来完全正常**（两边都是 `blob:stub/0`）。第一版就是这样，
      // 它在一条断言上表现为"收了两遍同一个地址"，而原因藏在另一个文件里。
      const address = `blob:stub/${String(addressSeq)}`;
      addressSeq += 1;
      created.push(address);
      blobs.set(address, blob);
      return address;
    },
    revokeObjectURL(address: string): void {
      revoked.push(address);
    },
  };

  const doc = {
    createElement(tag: string): DownloadAnchor {
      if (tag !== 'a') {
        throw new Error(`下载只该造 <a>，这里造了 <${tag}>`);
      }
      let clicks = 0;
      const anchor: DownloadAnchor = {
        href: '',
        download: '',
        rel: '',
        style: { display: '' },
        get clicks(): number {
          return clicks;
        },
        click(): void {
          clicks += 1;
        },
        remove(): void {
          attached.delete(anchor);
        },
      };
      anchors.push(anchor);
      return anchor;
    },
    body: {
      append(node: DownloadAnchor): void {
        attached.add(node);
      },
    },
  };

  const documentStub = stubGlobal('document', doc);
  const urlStub = stubGlobal('URL', url);
  let restored = false;

  return {
    restore(): void {
      if (restored) {
        return;
      }
      restored = true;
      urlStub.restore();
      documentStub.restore();
    },
    anchors,
    created,
    revoked,
    blobAt: (address: string): Blob | undefined => blobs.get(address),
    get attached(): number {
      return attached.size;
    },
  };
}
