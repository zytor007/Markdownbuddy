import { create } from 'zustand';
import type { Draft } from './drafts.ts';
import type { LanguageChoice } from '../locales/languages.ts';

export interface Trial {
  value: string;
  previous?: string;
  dirty: boolean;
  written?: string;
  availableRecovery?: Draft;
  versions?: readonly Draft[];
  storageError?: boolean;
}
type Trials = Partial<Record<LanguageChoice, Trial>>;
interface TrialState {
  drafts: Trials;
  busy: boolean;
  update: (language: LanguageChoice, draft?: Trial) => void;
}

// One window can host multiple samples. Never put virtual paths on the disk watch list.
export const useTrials = create<TrialState>((set) => ({
  drafts: {},
  busy: false,
  update(language, draft) {
    set(({ drafts }) => {
      const next = { ...drafts };
      if (draft) next[language] = draft;
      else delete next[language];
      return { drafts: next };
    });
  },
}));

export function unsavedTrials(drafts: Trials) {
  return (Object.keys(drafts) as LanguageChoice[]).filter(key => drafts[key]?.dirty);
}
