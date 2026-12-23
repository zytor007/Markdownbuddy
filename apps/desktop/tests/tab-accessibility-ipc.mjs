import { mockIPC, mockWindows } from './tauri-mocks.js';

const paths = ['/workspace/a/same.md', '/workspace/b/same.md'];
const originalText = window.__markdownBuddyOptions?.text ?? '# Duplicate name\n\nKeyboard-accessible tab test.\n';
const documents = new Map();
const {
  startEmpty = false,
  language = 'zh-CN',
  blockedPath,
  recent = [],
  initialPaths = paths,
  pressurePaths = [],
} = window.__markdownBuddyOptions ?? {};
let failSave = null;
let failExport = false;
const exportsWritten = [];
let suggestedPath;
let saveTarget = '/workspace/b/same-utf8.md';
function snapshot(path, text = originalText, version = 1) {
  const blocked = path === blockedPath;
  return {
    path,
    fileName: path.split('/').at(-1),
    directory: path.slice(0, path.lastIndexOf('/')),
    text,
    byteLen: new TextEncoder().encode(text).length,
    modifiedMs: version,
    contentHash: 'fixture:' + version,
    encoding: blocked
      ? { label: 'GBK', kind: 'legacy', hasBom: false }
      : { label: 'UTF-8', kind: 'utf8', hasBom: false },
    lineEndings: { label: 'LF', breaks: text.split('\n').length - 1, mixed: false },
    lossless: true,
    autoSaveAllowed: !blocked,
    saveBlocked: blocked ? { code: 'non_utf8', message: 'legacy file', detected: 'GBK' } : null,
  };
}
const fromDisk = path => documents.get(path) ?? snapshot(path);
let savedCopy = null;
const saves = [];
let windowCloseReady = false;
let windowDestroyed = 0;
const session = {
  recent,
  view: {
    tabs: startEmpty ? [] : initialPaths,
    lastPath: startEmpty ? null : initialPaths.at(-1) ?? null,
    mode: 'read',
    fontScale: window.__markdownBuddyOptions?.fontScale,
    language,
    syncDirs: [],
  },
};

async function loadPressureDocument(path) {
  if (!pressurePaths.includes(path) || documents.has(path)) return;
  const response = await fetch('/__pressure/' + encodeURIComponent(path));
  if (!response.ok) throw new Error('Missing pressure document ' + path);
  documents.set(path, snapshot(path, await response.text()));
}

mockWindows('main');
mockIPC(async (command, args) => {
  switch (command) {
    case 'initial_document_path':
      return null;
    case 'check_update':
      return { rid: 42, version: '0.1.1', date: '2026-12-23T04:00:00Z', exitsOnInstall: false };
    case 'plugin:resources|close':
      return null;
    case 'session_load':
    case 'session_remember':
    case 'session_set_tabs':
    case 'session_save_view':
      return session;
    case 'session_forget':
      session.recent = session.recent.filter(entry => entry.path !== args.path);
      return session;
    case 'probe_fonts':
      return { verdict: 'available', reason: null, dirsScanned: 1, matches: 1, remedies: [] };
    case 'watch_set':
      return { watched: args.paths, polled: [], builtin: true };
    case 'ensure_sample': {
      const path = '/samples/field-notes.' + args.language + '.md';
      const response = await fetch(path);
      if (!response.ok) throw new Error('Missing sample ' + path);
      documents.set(path, snapshot(path, await response.text()));
      return path;
    }
    case 'open_document':
    case 'read_document':
      await loadPressureDocument(args.path);
      return fromDisk(args.path);
    case 'plugin:dialog|save':
      suggestedPath = args.options.defaultPath;
      return saveTarget;
    case 'create_markdown_file':
      if (documents.has(args.path)) throw { code: 'file_exists', path: args.path, message: 'File exists' };
      documents.set(args.path, snapshot(args.path, args.text ?? ''));
      if (args.text !== undefined) saves.push({ path: args.path, text: args.text });
      return null;
    case 'export_revision': return '';
    case 'write_export':
      if (failExport) throw { code: 'write_failed', path: args.targetPath, message: 'Disk full' };
      exportsWritten.push(args);
      return { path: args.targetPath, bytesWritten: new TextEncoder().encode(args.contents).length };
    case 'plugin:window|destroy':
      windowDestroyed += 1;
      return null;
    case 'save_as_utf8':
      savedCopy = { path: args.target, text: args.text };
      return {
        path: args.target,
        bytesWritten: new TextEncoder().encode(String(args.text)).length,
        encoding: { label: 'UTF-8', kind: 'utf8', hasBom: false },
        encodingChanged: true,
        modifiedMs: 2,
        contentHash: 'fixture:utf8-copy',
      };
    case 'save_document': {
      const disk = fromDisk(args.path);
      if (args.path === failSave) {
        throw { code: 'write_failed', path: args.path, message: 'Disk full' };
      }
      if (args.request.expectedContentHash !== disk.contentHash ||
          args.request.expectedModifiedMs !== disk.modifiedMs || args.request.expectedByteLen !== disk.byteLen) {
        throw { code: 'file_changed_on_disk', path: args.path, message: 'Revision changed' };
      }
      if (disk.saveBlocked) throw disk.saveBlocked;
      const next = snapshot(args.path, args.request.text, disk.modifiedMs + 1);
      documents.set(args.path, next);
      saves.push({ path: args.path, text: next.text });
      return {
        path: args.path,
        bytesWritten: next.byteLen,
        encoding: next.encoding,
        encodingChanged: false,
        modifiedMs: next.modifiedMs,
        contentHash: next.contentHash,
      };
    }
    default:
      throw new Error(`Unexpected fixture IPC: ${command}`);
  }
}, { shouldMockEvents: true });

const invoke = window.__TAURI_INTERNALS__.invoke;
window.__markdownBuddyDocumentListenerReady = false;
window.__TAURI_INTERNALS__.invoke = async (command, args) => {
  if (command === 'plugin:event|listen' && args.event === 'document:changed') {
    window.__markdownBuddyDocumentListenerReady = true;
  }
  if (command === 'plugin:event|listen' && args.event === 'tauri://close-requested') {
    windowCloseReady = true;
  }
  return invoke(command, args);
};
window.__markdownBuddyFixture = {
  changeActiveFile: async () => {
    const diskText = '# Duplicate name\n\nDisk revision from another editor.\n';
    documents.set(paths[1], snapshot(paths[1], diskText, fromDisk(paths[1]).modifiedMs + 1));
    await window.__TAURI_INTERNALS__.invoke('plugin:event|emit', {
      event: 'document:changed',
      payload: { paths: [paths[1]] },
    });
  },
  savedCopy: () => savedCopy,
  windowCloseReady: () => windowCloseReady,
  windowDestroyed: () => windowDestroyed,
  saves: () => saves,
  suggestedPath: () => suggestedPath,
  chooseTarget: target => { saveTarget = target; },
  failExport: value => { failExport = value; },
  exportsWritten: () => exportsWritten,
  failSaveFor: path => { failSave = path; },
  requestWindowClose: async () => {
    await window.__TAURI_INTERNALS__.invoke('plugin:event|emit', {
      event: 'tauri://close-requested',
      payload: {},
    });
  },
};
