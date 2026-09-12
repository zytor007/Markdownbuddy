/**
 * `pnpm tokens` 的入口。
 *
 * **先校验，再生成。** 规范不过就不产出文件 —— 否则下游会拿到一份不符合
 * 自己规范的令牌，而且没人会去看那份 CSS 到底对不对。
 *
 * 这个顺序也让 CI 变得简单：跑一次 `pnpm tokens`，既生成产物又当校验门禁。
 */

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { emitCss, emitJson } from './emit.ts';
import { emitSpecimen } from './specimen.ts';
import { runChecks } from './validate.ts';

const here = dirname(fileURLToPath(import.meta.url));
const distDir = join(here, '..', 'dist');

async function main(): Promise<void> {
  const results = runChecks();
  const failed = results.filter((result) => !result.ok);
  const nameWidth = Math.max(...results.map((result) => result.name.length));

  for (const result of results) {
    const mark = result.ok ? ' ok ' : 'FAIL';
    console.log(`${mark}  ${result.name.padEnd(nameWidth)}  ${result.detail}`);
  }

  console.log(`\n${results.length - failed.length}/${results.length} 项排版规范检查通过`);

  if (failed.length > 0) {
    console.error(`\n${failed.length} 项未通过，**已中止生成**（不会写出不合规的令牌）。`);
    // 用 exitCode 而不是 `process.exit()`：让已经排队的 stdout 先刷出去，
    // 否则重定向到文件时最容易丢掉的就是最后那段错误信息。
    process.exitCode = 1;
    return;
  }

  await mkdir(distDir, { recursive: true });
  await writeFile(join(distDir, 'tokens.css'), emitCss(), 'utf8');
  await writeFile(join(distDir, 'tokens.json'), emitJson(), 'utf8');
  // 样张是单文件（令牌 CSS 已内联），双击即可打开、也能直接发出去。
  await writeFile(join(distDir, 'specimen.html'), emitSpecimen(), 'utf8');

  console.log('已生成 dist/tokens.css、dist/tokens.json、dist/specimen.html');
}

await main();
