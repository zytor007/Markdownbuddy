/** Desktop file URL handling for document-relative export references. */

export function nativePathToFileUrl(path: string): URL | null {
  const normalized = path.replaceAll('\\', '/');
  if (/^[A-Za-z]:\//.test(normalized)) {
    return new URL(`file:///${normalized}`);
  }
  if (normalized.startsWith('/')) {
    return new URL(`file://${normalized}`);
  }
  return null;
}

function nativePathFromFileUrl(url: URL): string | null {
  if (url.protocol !== 'file:' || (url.hostname !== '' && url.hostname !== 'localhost')) {
    return null;
  }
  let path: string;
  try {
    path = decodeURIComponent(url.pathname);
  } catch {
    return null;
  }
  return /^\/[A-Za-z]:\//.test(path) ? path.slice(1).replaceAll('/', '\\') : path;
}

function isWithinDirectory(pathUrl: URL, directoryUrl: URL): boolean {
  const path = pathUrl.pathname;
  const root = directoryUrl.pathname.endsWith('/') ? directoryUrl.pathname : `${directoryUrl.pathname}/`;
  const left = /^\/[A-Za-z]:\//.test(path) ? path.toLowerCase() : path;
  const right = /^\/[A-Za-z]:\//.test(root) ? root.toLowerCase() : root;
  return left.startsWith(right);
}

/** Resolve a Markdown reference to a local absolute path without escaping the source folder. */
export function resolveLocalPath(
  reference: string,
  sourcePath: string,
  options: { readonly withinSourceDirectory?: boolean } = {},
): string | null {
  if (reference.trim() === '' || /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(reference)) {
    return null;
  }

  const sourceUrl = nativePathToFileUrl(sourcePath);
  if (sourceUrl === null) {
    return null;
  }

  try {
    const directoryUrl = new URL('.', sourceUrl);
    const resolved = new URL(reference, directoryUrl);
    if (resolved.protocol !== 'file:' || resolved.hostname !== '') {
      return null;
    }
    if (options.withinSourceDirectory !== false && !isWithinDirectory(resolved, directoryUrl)) {
      return null;
    }
    return nativePathFromFileUrl(resolved);
  } catch {
    return null;
  }
}
