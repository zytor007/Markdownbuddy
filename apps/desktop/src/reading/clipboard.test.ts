/**
 * 剪贴板接线的测试。
 *
 * 这一层的判据只有两类：**什么时候不该出复制按钮**（宿主没这个能力），
 * 以及**出了按钮之后失败会不会被吞掉**。后者是这一层唯一容易静默出错的地方 ——
 * 用户按了没反应，他会以为是自己没点中，而不是"复制这条路坏了"。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CLIPBOARD, createClipboardWriter, type ClipboardSource } from './clipboard.ts';

/** 造一个替身宿主：记下被写进去的文本，并让调用方决定这次成功还是失败。 */
function recorder(
  settle: (text: string) => Promise<void> = () => Promise.resolve(),
): { readonly source: ClipboardSource; readonly written: string[] } {
  const written: string[] = [];
  return {
    source: {
      clipboard: {
        writeText: (text: string) => {
          written.push(text);
          return settle(text);
        },
      },
    },
    written,
  };
}

test('宿主根本没有剪贴板 → 不给写手（界面于是不出复制按钮）', () => {
  // 三种"没有"都要走同一条路：整个 navigator 就没有 / 有 navigator 没 clipboard /
  // 有 clipboard 但没 writeText。第三种在真机上出现过（宿主只实现了读）。
  assert.equal(createClipboardWriter(undefined), undefined);
  assert.equal(createClipboardWriter({}), undefined);
  assert.equal(createClipboardWriter({ clipboard: {} }), undefined);
});

test('`writeText` 存在但不是函数 → 也不给写手（宿主实现跑偏）', () => {
  // 跨进程 / 跨实现的边界上，"类型说是函数、实际不是"是常态。判据写在
  // `typeof … === 'function'` 上，而不是 `!== undefined`。
  const broken = { clipboard: { writeText: '不，我不是函数' } } as unknown as ClipboardSource;
  assert.equal(createClipboardWriter(broken), undefined);
});

test('写下去的是**原样**那一串（换行与缩进一个字符都不许改）', async () => {
  const spy = recorder();
  const writer = createClipboardWriter(spy.source);
  assert.ok(writer !== undefined, '前置自检：这个宿主应当拿得到写手');

  const text = 'fn main() {\n\tprintln!("hi");\n}\n';
  await writer.writeText(text);

  assert.deepEqual(spy.written, [text]);
});

test('宿主 reject → 原样 reject（按钮要能显示"复制失败"）', async () => {
  // 权限被拒 / 文档没聚焦时，`navigator.clipboard` 真的会 reject。吞掉它，
  // 按钮就永远停在"复制"上 —— 而"复制坏了"和"我没点中"在用户眼里长得一样。
  const spy = recorder(() => Promise.reject(new Error('NotAllowedError')));
  const writer = createClipboardWriter(spy.source);
  assert.ok(writer !== undefined, '前置自检');

  await assert.rejects(writer.writeText('x'), /NotAllowedError/);
});

test('宿主**同步**抛 → 变成 reject，不许从点击监听里飞出去', async () => {
  // 非安全上下文 / 权限被拒的某些实现会在调用处同步抛。同步抛会穿过
  // `void clipboard.writeText(…).then(…)`：`.then` 那一句根本执行不到，
  // 异常变成一条没人处理的错误 —— 按钮同样停在"复制"上。
  const sync = {
    clipboard: {
      writeText: () => {
        throw new Error('Illegal invocation');
      },
    },
  } satisfies ClipboardSource;
  const writer = createClipboardWriter(sync);
  assert.ok(writer !== undefined, '前置自检');

  // ⚠️ 只调**一次**：先 `doesNotThrow` 再 `rejects` 会创建两个 Promise，
  // 前一个没人接管 → 变成一条 unhandledRejection，把整条用例判红（踩过）。
  let promise: Promise<void> | undefined;
  try {
    promise = writer.writeText('x');
  } catch (error) {
    assert.fail(`同步抛出来了 —— 要的是"被拒的 Promise"：${String(error)}`);
  }

  assert.ok(promise !== undefined, '前置自检：调用处应当拿到一个 Promise');
  await assert.rejects(promise, /Illegal invocation/);
});

test('`writeText` 绑在 clipboard 上调用（真机上否则是 Illegal invocation）', async () => {
  // 方法是 `Clipboard` 上的，取出函数单独调、或丢进别的上下文里调，
  // 在 WebKit 上直接抛 —— 而替身完全不在乎 `this`，所以这条只能显式钉住。
  const seen: { readonly self: unknown; readonly text: string }[] = [];
  const source = {
    clipboard: {
      writeText(this: unknown, text: string): Promise<void> {
        seen.push({ self: this, text });
        return Promise.resolve();
      },
    },
  } satisfies ClipboardSource;

  const writer = createClipboardWriter(source);
  assert.ok(writer !== undefined, '前置自检');
  await writer.writeText('x');

  assert.equal(seen.length, 1, '前置自检：宿主的方法应当真的被调了一次');
  assert.equal(seen[0]?.self, source.clipboard, '必须以 clipboard 为接收者调用');
});

test('应用单例在裸 Node 里是 `undefined`（这里没有剪贴板，于是不出按钮）', () => {
  // ⚠️ 这条守的是**测试环境**里的取值：Node 有 `navigator`、但没有 `clipboard`。
  // 顺带证明了模块顶层那次读取不碰 DOM（否则 import 就会炸）。
  // 浏览器 / WebView 里的取值这一层验不了 —— 那里是 `undefined` 还是真写手，
  // 得在真机上跑（见模块头注第 3 条）。
  assert.equal(CLIPBOARD, undefined);
});
