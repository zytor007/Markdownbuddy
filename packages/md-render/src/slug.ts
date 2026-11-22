/**
 * 标题锚点的生成规则。
 *
 * ## 为什么必须可复现
 *
 * 锚点 id 会同时出现在两个地方：正文标题上，以及大纲侧栏的链接里。
 * 两者必须一致；而且同一份文档每次解析出来也必须一致 —— 否则"滚动到
 * 第三个标题"这类逻辑会因为重新解析而错位。
 *
 * ## 为什么自己写而不是用现成 slug 库
 *
 * 现成的 slug 库大多面向英文，会把汉字整段删掉，得到一个空 id，
 * 于是所有中文标题塌成 `section`、`section-1`、`section-2`……
 * 中文文档的大纲就此失去可读性。这里的规则保留汉字。
 */

/** 一个标题及其锚点。 */
export interface Heading {
  /** 锚点 id，全文档唯一。 */
  readonly id: string;
  /** 1–6。 */
  readonly level: number;
  /** 标题的纯文本，已去掉行内标记。 */
  readonly text: string;
}

/**
 * 把标题文本转成锚点。
 *
 * 规则（尽量贴近 GitHub 的习惯，但保留汉字）：
 *
 * 1. 转小写
 * 2. 删掉标点，保留字母、数字、汉字、空格、连字符、下划线
 * 3. 空白折叠成一个连字符
 * 4. 去掉首尾连字符
 */
export function slugify(text: string): string {
  const slug = text
    .trim()
    .toLowerCase()
    // `\p{L}` 覆盖了汉字（它们属于 Letter），所以中文标题能留下可读的锚点。
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s+/g, '-')
    .replace(/^-+|-+$/g, '');

  return slug;
}

/**
 * 锚点去重器。
 *
 * 同一份文档里标题重名很常见（比如好几个「参数」），而 id 必须唯一。
 * 沿用 GitHub 的编号方式：第二个叫 `foo-1`、第三个 `foo-2`……
 */
export class Slugger {
  readonly #seen = new Map<string, number>();

  /** 分配一个唯一锚点。 */
  next(text: string): string {
    const base = slugify(text) || 'section';
    const count = this.#seen.get(base);

    if (count === undefined) {
      this.#seen.set(base, 0);
      return base;
    }

    let next = count + 1;
    while (this.#seen.has(`${base}-${next}`)) {
      next += 1;
    }
    const id = `${base}-${next}`;
    this.#seen.set(base, next);
    this.#seen.set(id, 0);
    return id;
  }
}
