// Publication copy is independent of the host UI. Every export selects its
// own catalog so concurrent jobs cannot change each other's language.
const zh = {
  untitled: '未命名文档', contents: '目录', htmlTitle: 'MarkdownBuddy 导出',
  orphans: '未被引用的脚注：',
  orphan: (id: string) => `脚注定义 \`${id}\` 没有任何引用，已追加到文末`,
  missingNote: (id: string) => `脚注引用 ${id || '（无 href）'} 找不到对应定义，已退化成上标编号`,
  graph: '图表未嵌入，按源码显示：', graphDetail: '图表块未嵌入（本批不渲染图表）：',
  rawBlock: '原始 HTML 未解析，按源码显示：', rawInline: '原始 HTML',
  htmlBlockDetail: '原始 HTML 未解析：', htmlInlineDetail: '行内原始 HTML 未解析：',
  blocked: '图片不在可读取的文档目录内，已保留为占位', unavailable: '图片无法读取',
  missingSrc: '图片缺少 src', missingSrcDetail: '图片没有 src', embed: '图片无法嵌入',
  embedDetail: (path: string) => `图片 ${path} 需要在导出前排成文件（data: / 网络地址无法直接嵌入）`,
  mathBlock: '公式未能转换，按源码显示：', mathInline: '公式未能转换',
  mathDetail: (commands: string) => `公式含未支持的 TeX 命令 ${commands}：`,
  length: (n: number) => `…（共 ${n.toLocaleString('zh-CN', {useGrouping:false})} 字符）`,
};
const en: typeof zh = {
  untitled: 'Untitled document', contents: 'Contents', htmlTitle: 'MarkdownBuddy export',
  orphans: 'Unreferenced footnotes',
  orphan: id => `Footnote ${id} has no reference. It appears at the end.`,
  missingNote: id => `Missing definition for ${id || 'a footnote'}. The superscript is retained.`,
  graph: 'Diagram source', graphDetail: 'Could not embed the diagram. ',
  rawBlock: 'HTML source', rawInline: 'Raw HTML',
  htmlBlockDetail: 'Unparsed HTML. ', htmlInlineDetail: 'Unparsed inline HTML. ',
  blocked: 'An image outside the readable folder was replaced with a placeholder.', unavailable: 'Image unavailable',
  missingSrc: 'Missing image source', missingSrcDetail: 'Image has no src attribute', embed: 'Image could not be embedded',
  embedDetail: path => `Save the image as a local file before exporting (${path}).`,
  mathBlock: 'Unconverted formula source', mathInline: 'Unconverted formula',
  mathDetail: commands => `Unsupported TeX commands (${commands}). `,
  length: n => `… (${n.toLocaleString('en-US')} characters)`,
};

export const publicationCopy = { zh, en };
export type PublicationLanguage = keyof typeof publicationCopy;
export function copyFor(language?: PublicationLanguage) {
  return publicationCopy[language ?? 'zh'];
}
