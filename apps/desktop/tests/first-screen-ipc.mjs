// Loaded by the test preview before the production entry module.
import { mockIPC, mockWindows } from './tauri-mocks.js';

const path = '/fixtures/first-screen.md';
const session = {
  recent: [{ path, fileName: 'first-screen.md', openedAt: 1 }],
  view: { tabs: [], lastPath: null, mode: 'read', language: 'zh-CN', syncDirs: [] },
};

mockWindows('main');
mockIPC(async (command, args) => {
  switch (command) {
    case 'initial_document_path':
      return null;
    case 'session_load':
    case 'session_remember':
    case 'session_set_tabs':
    case 'session_save_view':
      return session;
    case 'probe_fonts':
      return { verdict: 'available', reason: null, dirsScanned: 1, matches: 1, remedies: [] };
    case 'watch_set':
      return { watched: args.paths, polled: [], builtin: true };
    case 'open_document': {
      if (args.path !== path) throw new Error(`Unexpected fixture path: ${args.path}`);
      const response = await fetch('/__test/document.json', { cache: 'no-store' });
      if (!response.ok) throw new Error(`Fixture request failed: ${response.status}`);
      return response.json();
    }
    default:
      throw new Error(`Unexpected fixture IPC: ${command}`);
  }
}, { shouldMockEvents: true });
