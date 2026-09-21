/**
 * 临时仓库的清理 —— `tests/perf/*.test.mjs` 共用一份。
 *
 * ## ⚠️ 为什么不直接写 `rmSync`
 *
 * 本机（WorkBuddy CLI 的运行环境）给 `fs.rmSync` **注入了一道批量删除守卫**：
 * 一轮里删到 50 个条目就抛
 *
 * ```
 * [safe-delete][SAFE_DELETE_BULK_CONFIRM_REQUIRED] {"count":51,"threshold":50,...}
 * ```
 *
 * 它抛在**清理阶段** —— 那时断言早就跑完了 —— 于是"这一轮删了多少个临时目录"
 * 会决定门禁的颜色。实测：`regression.test.mjs` 那条符号链接用例
 * （验 `realpathSync`）在连跑时**时红时绿**，失败信息里却是上面那串
 * `SAFE_DELETE_BULK_CONFIRM_REQUIRED`，与它要验的东西毫无关系。
 * 本批的突变验证里它被**连带**报进几乎每一条突变的失败列表，把结论搅浑过一次。
 *
 * ⇒ 清理是**善后**，不是判据。吞掉异常，临时目录留给系统回收。
 *
 * ⚠️ 这条**只在清理阶段**成立：不要拿它包住任何"被断言依赖"的文件操作。
 * 真要验"某个文件被删掉了"，用 `existsSync` 断言，别用清理的返回值。
 *
 * ⚠️ 本文件**不叫** `*.test.mjs`，所以不会被 `node --test tests/perf/*.test.mjs`
 * 当测试收走（与 `apps/desktop/src/reading/test-globals.ts` 同一个做法）。
 */

import { rmSync } from 'node:fs';

/** 删掉一个临时目录。**刻意吞掉异常** —— 理由见文件头。 */
export function cleanupTemp(root) {
  try {
    rmSync(root, { recursive: true, force: true });
  } catch {
    // 环境守卫拦下了清理 —— 不影响判据，临时目录交给系统。
  }
}
