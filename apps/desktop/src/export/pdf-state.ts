import type { PdfExportStatus } from '../ipc/types.ts';

export type PdfTerminalOutcome = 'pending' | 'complete' | 'cancelled' | 'failed';

/**
 * Resolve the backend terminal state before applying the frontend's cancel intent.
 *
 * Cancellation is a request, not proof that the output was discarded. A job that
 * already committed a complete PDF wins the race and must be reported as success.
 */
export function pdfTerminalOutcome(
  status: Pick<PdfExportStatus, 'done' | 'phase' | 'outputPath' | 'bytesWritten'>,
  cancelRequested: boolean,
): PdfTerminalOutcome {
  if (!status.done) {
    return 'pending';
  }
  if (status.phase === 'complete' && status.outputPath !== null && status.bytesWritten !== null) {
    return 'complete';
  }
  if (status.phase === 'cancelled') {
    return 'cancelled';
  }
  // Keep the argument explicit so the race policy is visible at the call site:
  // a cancel request does not override a backend failure or incomplete result.
  void cancelRequested;
  return 'failed';
}
