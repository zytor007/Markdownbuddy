/**
 * 「编辑器该带什么扩展」的测试 —— 守的是**底座那一段**与**与档有关的那一段**，
 * 以及**编辑器键位与全局键位互不吃掉**。
 *
 * ⚠️ 本文件**不组装**完整扩展列表。组装是 `session.ts` 的 `initialStateFor` 的事，
 * 它有自己的用例（`session.test.ts`）—— 在这里再写一份"底座 + 档"的拼法，
 * 就是第三份口径，而三份口径里有两份可以悄悄错。
 * 这里只问两段各自是什么：
 *
 * | 用例组 | 判据 |
 * |---|---|
 * | `modeExtensionsFor` | 源码态**空**、编辑态**就是**实时预览那三条（差分） |
 * | 底座 | GFM 真的在（表格解析得出来）；`Enter` 的先后顺序对 |
 * | 键位冲突 | `SHORTCUTS` 里的七条与 `keymap` facet 里的每一条都不重叠 |
 *
 * ## 各组各自的静默故障
 *
 * | 这一组 | 漏了它会长什么样 |
 * |---|---|
 * | `modeExtensionsFor` | 源码态也多给两条 ⇒ 切过去看到的还是**渲染后的样子**。而这件事**没有任何报错**（见 `session.test.ts` 里那条"effect 静默丢弃"） |
 * | 底座 GFM | 漏了 `base: markdownLanguage` ⇒ 表格 / 任务列表 / 删除线在编辑态**静默不装饰**（照旧显示源码），而所有断言还是绿的 |
 * | 键位顺序 | `defaultKeymap` 的 `Enter` 抢在 markdown 前面 ⇒ 列表里回车**不再续行**（看得见，但很容易被当成别的问题去查） |
 * | 键位冲突 | 全局键位被编辑器吃掉 ⇒ 光标在编辑器里时那条快捷键**不生效**，在别处却正常。CM 的 keydown 挂在 `contentDOM` 上（目标阶段），我们的挂在 `window` 上（冒泡阶段）—— 目标阶段先跑，所以 CM 赢，而**我们这边一声不响** |
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { defaultKeymap, insertNewlineAndIndent } from '@codemirror/commands';
import { insertNewlineContinueMarkup } from '@codemirror/lang-markdown';
import { searchKeymap } from '@codemirror/search';
import { EditorState } from '@codemirror/state';
import { keymap } from '@codemirror/view';

import { SHORTCUTS, type Accelerator, type Platform } from '../app/accelerator.ts';
import {
  editorBaseExtensions,
  livePreviewExtensions,
  modeExtensionsFor,
} from './editorExtensions.ts';
import { fromEditorState } from './livePreview.ts';
import { docState, stubPort } from './test-doc.ts';

const PLATFORMS: readonly Platform[] = ['macos', 'windows', 'linux'];

// ---------------------------------------------------------------------------
// 与档有关的那一段
// ---------------------------------------------------------------------------

test('⚠️ 差分：源码态那一段是**空**的，编辑态那一段就是实时预览那三条', () => {
  // "两档的差别**只有**实时预览那三条"这条命题的机器判据。拆成
  // `editorBaseExtensions` / `livePreviewExtensions` / `modeExtensionsFor` 三个导出
  // 就是为了它 —— 不然这条命题只能靠"读一遍 `editorExtensions.ts` 确认"。
  const port = stubPort();
  const live = livePreviewExtensions({ port });

  assert.deepEqual(
    modeExtensionsFor('source', { port }),
    [],
    '源码态多给了东西 —— 多出来的那部分会在源码态生效，而"源码态一个字都不藏"就没了',
  );
  assert.equal(
    modeExtensionsFor('edit', { port }).length,
    live.length,
    '编辑态那一段与"实时预览那三条"对不上',
  );
});

test('底座每次调用交回**新数组**（调用方可以自己拼，不会互相污染）', () => {
  const first = editorBaseExtensions();
  const second = editorBaseExtensions();
  assert.notEqual(first, second);
  assert.equal(first.length, second.length);
});

// ---------------------------------------------------------------------------
// 底座
// ---------------------------------------------------------------------------

test('⚠️ 底座带的是 GFM，不是 CommonMark（表格解析得出来）', () => {
  // 漏掉 `base: markdownLanguage` 的症状是表格 / 任务列表 / 删除线
  // **静默不装饰**（照旧显示源码），而所有断言都还是绿的 —— 因为没有任何
  // 用例会去问它们。所以这里直接问：这三种构造的节点在不在。
  const table = '| a | b |\n| - | - |\n| 1 | 2 |\n';
  const state = EditorState.create({ doc: table, extensions: editorBaseExtensions() });
  const names = new Set<string>();
  (function walk(node: { readonly name: string; readonly children: readonly unknown[] }): void {
    names.add(node.name);
    for (const child of node.children) {
      walk(child as { readonly name: string; readonly children: readonly unknown[] });
    }
  })(fromEditorState(state));

  for (const name of ['Table', 'TableHeader', 'TableRow'] as const) {
    assert.ok(names.has(name), `GFM 没生效：语法树里没有 ${name}（底座少了 base: markdownLanguage？）`);
  }
});

// ---------------------------------------------------------------------------
// 键位
// ---------------------------------------------------------------------------

test('⚠️ markdown 的 `Enter` 排在 `defaultKeymap` 的 `Enter` 之前（否则列表里回车不再续行）', () => {
  const state = EditorState.create({
    doc: '- a\n',
    extensions: editorBaseExtensions(),
  });

  // `keymap` facet 的值是"一组一组"的（每次 `keymap.of(...)` 一组），按
  // **优先级**排，优先级相同才按写的先后。而 `@codemirror/view` 的做法是
  // **不覆盖、把两个 run 都推进同一个数组**（`binding.run.push(command)`，
  // 6.43.12 实测），然后按顺序试到第一个返回 `true` 的为止 —— 所以**顺序决定谁生效**。
  //
  // ⚠️ 这一条守的是 `editorBaseExtensions` 里那个 `Prec.low`。markdown 那边
  // 是 `Prec.high`，于是"不包 `Prec`"与"包 `Prec.high`"**今天**也能得到正确顺序
  // （前者靠数组位置、后者靠打平后仍然靠数组位置），只有 `Prec.low` 是
  // "写在哪儿都对"。所以突变验证的落点是 `Prec.low` → **`Prec.highest`**
  // —— 改成 `Prec.high` 是**突变不掉**的（它只把两者打成平手）。
  const runs = state
    .facet(keymap)
    .flat()
    .filter((binding) => binding.key === 'Enter')
    .map((binding) => binding.run);

  assert.equal(
    runs[0],
    insertNewlineContinueMarkup,
    'markdown 的 Enter 不在第一位 —— 列表里回车不会续行。' +
      '`editorBaseExtensions` 里那个 `Prec.low` 是不是被拿掉了？',
  );
  assert.ok(
    runs.includes(insertNewlineAndIndent),
    '`defaultKeymap` 的 Enter 不见了 —— 它该还在，只是排在后面（不在列表里时用它）',
  );
});

// ---------------------------------------------------------------------------
// 全局键位 vs 编辑器键位
// ---------------------------------------------------------------------------

/** CM 的键位串里被当作修饰键的名字。 */
const CM_MODIFIERS = new Set(['Mod', 'Ctrl', 'Cmd', 'Meta', 'Shift', 'Alt']);

interface ParsedBinding {
  readonly mod: boolean;
  readonly shift: boolean;
  readonly alt: boolean;
  /** macOS 上裸的 `Ctrl-` 是**字面** Ctrl（与我们的 `Mod` = `Cmd` 无关）。 */
  readonly literalCtrl: boolean;
  readonly key: string;
}

/**
 * 把 CM 的键位串解析成与 `Accelerator` 可比的形状。`null` = 这条跳过（见下面）。
 *
 * ## 三处必须照 CM 的口径来，不然扫出来的集合是假的
 *
 * * **`b.mac` 覆盖**：CM 里是 `let name = b[platform] || b.key`（6.43.12 实测），
 *   而 `defaultKeymap` 里有 **33 条**只有 `mac`、`key` 是 `null` 的条目
 *   （含 `Mod-Shift-z` 那条重做）。只看 `b.key` 会**整段漏掉**。
 * * **大写单字母 = 带 Shift**：CM 的 `normalizeKeyName` 里
 *   `/^[A-Z]$/` 会给它加上 shift（`Alt-A` 其实是 `Alt+Shift+A`）。
 * * **`b.shift`**：CM 会额外注册一条 `"Shift-" + name`（`add(scope, "Shift-" + name, b.shift, ...)`）。
 */
function parseBinding(spec: string, platform: Platform): ParsedBinding | null {
  // CM 自己的切法：`key.split(/ (?!$)/)`。切出多段就是多击键（`Mod-k Mod-b`），
  // 本仓的键表里一条都没有 —— 真有的话下面的"跳过数为 0"会红。
  const strokes = spec.split(/ (?!$)/);
  if (strokes.length !== 1) {
    return null;
  }

  const parts = (strokes[0] ?? '').split('-');
  const modifiers = new Set<string>();
  let index = 0;
  while (index < parts.length - 1) {
    const part = parts[index];
    if (part === undefined || !CM_MODIFIERS.has(part)) {
      break;
    }
    modifiers.add(part);
    index += 1;
  }

  let key = parts.slice(index).join('-');
  const isMac = platform === 'macos';
  // 大写单字母 = 带 Shift（CM 的 `normalizeKeyName` 口径）
  const uppercaseLetter = /^[A-Z]$/.test(key);
  if (uppercaseLetter) {
    key = key.toLowerCase();
  }

  return {
    mod: modifiers.has('Mod') || (isMac ? modifiers.has('Cmd') || modifiers.has('Meta') : modifiers.has('Ctrl')),
    shift: modifiers.has('Shift') || uppercaseLetter,
    alt: modifiers.has('Alt'),
    literalCtrl: isMac && modifiers.has('Ctrl'),
    key,
  };
}

/** 这条 CM 绑定会不会把我们的这条加速键吃掉。 */
function overlaps(accelerator: Accelerator, binding: ParsedBinding): boolean {
  // `Accelerator` 一律要求 `Mod` 按住（`matchesAccelerator` 第一句就是这个），
  // 所以不带 `Mod` 的绑定、以及 mac 上字面 `Ctrl` 的绑定都不可能撞。
  if (!binding.mod || binding.literalCtrl) {
    return false;
  }
  if (accelerator.key.toLowerCase() !== binding.key) {
    return false;
  }
  // 省略 = **不关心**（见 `accelerator.ts` 的注），所以省略时两边都算重叠。
  if (accelerator.shift !== undefined && accelerator.shift !== binding.shift) {
    return false;
  }
  if (accelerator.alt !== undefined && accelerator.alt !== binding.alt) {
    return false;
  }
  return true;
}

/** 编辑态查找是唯一一个有意交给 CodeMirror 的全局键位。 */
function allowedSearchOverlap(name: string, binding: ParsedBinding): boolean {
  return (
    name === 'findInDocument' &&
    binding.mod &&
    !binding.alt &&
    !binding.literalCtrl &&
    binding.shift === false &&
    binding.key === 'f'
  );
}

/** 收集一份 state 里**实际会被绑定**的全部键位串（含平台覆盖与 `b.shift`）。 */
function boundSpecs(state: EditorState, platform: Platform): string[] {
  const specs: string[] = [];
  for (const binding of state.facet(keymap).flat()) {
    // CM 的取法是 `let name = b[platform] || b.key`，其中 `platform` 是
    // `'mac'` / `'win'` / `'linux'`。三个覆盖都要看，漏一个就会漏掉一整段。
    const override =
      platform === 'macos' ? binding.mac : platform === 'windows' ? binding.win : binding.linux;
    const name = override ?? binding.key;
    if (name === undefined || name === '') {
      continue;
    }
    specs.push(name);
    // CM 会额外注册一条 `"Shift-" + name`（`add(scope, "Shift-" + name, b.shift, ...)`）。
    if (binding.shift !== undefined) {
      specs.push(`Shift-${name}`);
    }
  }
  return specs;
}

test('编辑态查找的生产者确实是 `searchKeymap` 的 `Mod-f`', () => {
  const findBindings = searchKeymap.filter((binding) => binding.key === 'Mod-f');
  assert.equal(findBindings.length, 1, '`searchKeymap` 必须恰好提供一条 Mod-f');
  assert.equal(findBindings[0]?.shift, undefined, 'Mod-f 不应把 Shift 变体一起吃掉');
});

test('⚠️ 扫描器自己是准的：三条已知绑定必须扫得到（不然"没冲突"是假的）', () => {
  // 这条守的是**上面那个解析器**。它错了的症状是"扫出来一个很小的集合，
  // 于是什么都撞不上，用例全绿" —— 一个永远绿的冲突检测比没有更糟。
  const state = EditorState.create({ doc: 'x', extensions: editorBaseExtensions() });

  const windows = new Set(boundSpecs(state, 'windows'));
  assert.ok(windows.has('Mod-z'), '`historyKeymap` 的撤销没扫到');
  assert.ok(windows.has('Enter'), 'markdown / 默认键表里的 Enter 没扫到');
  assert.ok(windows.has('Mod-a'), '`defaultKeymap` 的 selectAll 没扫到');

  // 更硬的一条：`defaultKeymap` 里每一个带 `key` 的条目，都必须出现在扫描结果里。
  // 上面那三条只证明"三条特定的键扫到了"，这一条证明"**整张表**都扫到了"。
  for (const binding of defaultKeymap) {
    if (binding.key === undefined || binding.key === '') {
      continue;
    }
    assert.ok(windows.has(binding.key), `defaultKeymap 里的 \`${binding.key}\` 没扫到`);
  }

  // mac 上那 33 条 `key: null` + `mac:` 的条目 —— 只看 `b.key` 的话一条都扫不到。
  const macos = new Set(boundSpecs(state, 'macos'));
  assert.ok(macos.has('Mod-Shift-z'), 'mac 覆盖里的重做没扫到（`b.mac` 那条路断了？）');
  assert.ok(macos.has('Mod-z'), 'mac 上撤销该在（它走的是 `key` 那条路）');
});

test('⚠️ 全局键位与编辑器键位只允许编辑态查找这一处明确重叠', () => {
  // ⚠️ 这里走 `docState`（= `session.ts` 的 `initialStateFor`，**生产那条装配路径**），
  // 不是 `editorBaseExtensions()`。理由具体：T9c 第四批起，编辑态的键位不止底座
  // 那一份了（`tableNavigation()` 带回 `Tab` / `Shift-Tab`）—— 拿底座来扫，
  // 这份"一条都不撞"的结论就**漏掉了那两条**，而漏得悄无声息（本文件头注
  // 那条"第三份口径"的忌讳在这里是反着用的：不要自己拼 `base + live`，
  // 要调生产那个装配入口）。
  const state = docState('- a\n');
  const names = Object.keys(SHORTCUTS);

  for (const platform of PLATFORMS) {
    const parsed: ParsedBinding[] = [];
    for (const spec of boundSpecs(state, platform)) {
      const binding = parseBinding(spec, platform);
      if (binding === null) {
        assert.fail(`键位串 \`${spec}\` 解析不了 —— 解析器要跟上，不能靠"跳过"掩盖冲突`);
      }
      parsed.push(binding);
    }

    for (const name of names) {
      const accelerator: Accelerator = SHORTCUTS[name as keyof typeof SHORTCUTS];
      for (const binding of parsed) {
        const overlap = overlaps(accelerator, binding);
        assert.ok(
          !overlap || allowedSearchOverlap(name, binding),
          `${platform} 上 \`${name}\`（Mod+${accelerator.key}）与 CM 的 \`${binding.key}\` 撞了 —— ` +
            'CM 的 keydown 在目标阶段跑、我们的在 window 冒泡阶段，所以 CM 会先吃掉它。' +
            '只有编辑态查找允许这一处重叠，其他情况必须换键位或移除 CM 绑定',
        );
      }
    }
  }
});

test('⚠️ 我们的快捷键都要求 `Mod`，且键名都是单字符小写', () => {
  // 上面那个冲突判据的**前提**：`Accelerator` 一律隐含"按住 Mod"，而且 `key`
  // 是单个字符（`resolveAccelerator` 对长度不为 1 的会抛）。前提变了的话
  // 冲突判据要重新想一遍，所以把前提本身也钉住。
  for (const [name, accelerator] of Object.entries(SHORTCUTS)) {
    assert.equal(accelerator.key.length, 1, `${name} 的 key 不是单字符`);
    assert.equal(accelerator.key, accelerator.key.toLowerCase(), `${name} 的 key 不是小写`);
  }
});
