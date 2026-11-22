/** Print the complete export in the main WebView, including blocks outside the reading viewport. */
export async function printHtmlDocument(
  html: string, signal: AbortSignal, host = window, printWithMargins?: () => Promise<boolean>,
): Promise<void> {
  signal.throwIfAborted();
  const { document } = host;
  const source = new host.DOMParser().parseFromString(html, 'text/html');
  // The input is the document from buildHtmlDocument. Only its rendered article
  // and export stylesheet belong in the host window.
  const article = document.importNode(source.querySelector('article.mb-export')!, true);
  article.classList.add('app-print-document');
  const style = document.createElement('style');
  style.textContent = source.querySelector('style')!.textContent;
  const previousTitle = document.title;

  function dispose(): void {
    host.removeEventListener('afterprint', dispose);
    signal.removeEventListener('abort', dispose);
    if (!article.isConnected) {
      return;
    }
    article.remove();
    style.remove();
    document.documentElement.classList.remove('app-print-active');
    document.title = previousTitle;
  }

  document.head.append(style);
  document.body.append(article);
  document.documentElement.classList.add('app-print-active');
  if (!printWithMargins) {
    host.addEventListener('afterprint', dispose);
  }
  signal.addEventListener('abort', dispose);
  try {
    const images = Array.from(article.querySelectorAll('img'), (image) => {
      image.loading = 'eager';
      return image.decode();
    });
    // Force layout so the font set knows about previously unmounted formulae.
    article.getBoundingClientRect();
    await new Promise<void>((resolve) => {
      const done = () => {
        signal.removeEventListener('abort', done);
        resolve();
      };
      signal.addEventListener('abort', done);
      void Promise.allSettled([...images, document.fonts.ready]).then(done);
    });
    signal.throwIfAborted();
    document.title = source.title;
    // macOS Tauri returns a promise as soon as it hands off to AppKit. Keep the
    // article mounted until afterprint, or until the owner dismisses/retries.
    if (printWithMargins) {
      const printed = await printWithMargins();
      dispose();
      if (!printed) {
        throw new DOMException('Print cancelled', 'AbortError');
      }
    } else {
      await host.print();
    }
  } catch (error) {
    dispose();
    throw error;
  }
}
