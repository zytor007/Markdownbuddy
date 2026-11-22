// Prism reads its worker options when the core module is first evaluated.
import './prism-worker-options.ts';
import { installHighlightWorker, type HighlightWorkerScope } from '@markdownbuddy/md-render';

import { PRISM } from './prism.ts';

installHighlightWorker(self as unknown as HighlightWorkerScope, PRISM);
