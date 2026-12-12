/** Desktop file URL handling for document-relative export references. */

export function nativePathToFileUrl(path: string): URL | null {
  const windows = /^[A-Za-z]:[\\/]/.test(path);
  if (!windows && (!path.startsWith('/') || path.startsWith('//'))) {
    return null;
  }
  const normalized = windows ? `/${path.replaceAll('\\', '/')}` : path;
  const url = new URL('file:///');
  url.pathname = normalized.replaceAll('%', '%25').replaceAll('\\', '%5C');
  return url;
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
export function resolveLocalUrl(
  reference: string,
  sourcePath: string,
  options: { readonly withinSourceDirectory?: boolean } = {},
): URL | null {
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
    return resolved;
  } catch {
    return null;
  }
}

export function resolveLocalPath(
  reference: string,
  sourcePath: string,
  options: { readonly withinSourceDirectory?: boolean } = {},
): string | null {
  const url = resolveLocalUrl(reference, sourcePath, options);
  return url === null ? null : nativePathFromFileUrl(url);
}

/** A .typ file can read images below its project root with an ordinary typst compile. */
export function typstImagePath(assetPath: string, outputPath: string): string | null {
  const asset = nativePathToFileUrl(assetPath);
  const output = nativePathToFileUrl(outputPath);
  if (!asset || !output) return null;
  const directory = new URL('.', output);
  return isWithinDirectory(asset, directory) ? decodeURIComponent(asset.pathname.slice(directory.pathname.length)) : null;
}
