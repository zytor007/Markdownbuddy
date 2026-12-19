import sampleEn from '../../samples/field-notes.en-US.md?raw';
import sampleZh from '../../samples/field-notes.zh-CN.md?raw';
import type { LanguageChoice } from './languages.ts';

export const examples: Readonly<Record<LanguageChoice, string>> = {
  'zh-CN': sampleZh,
  'en-US': sampleEn,
};
