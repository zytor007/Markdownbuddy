type FrameScheduler = (callback: () => void) => unknown;

/** Yield to the WebView event loop without depending on a frame being painted. */
export function yieldToUi(schedule?: FrameScheduler): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      resolve();
    };
    const fallback = setTimeout(finish, 0);
    const frame = schedule ?? (typeof requestAnimationFrame === 'function' ? requestAnimationFrame : undefined);
    if (frame !== undefined) {
      frame(() => {
        clearTimeout(fallback);
        finish();
      });
    }
  });
}
