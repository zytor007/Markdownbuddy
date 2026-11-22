import type { PdfExportStatus } from '../ipc/types.ts';

export type PdfTerminalOutcome = 'pending' | 'complete' | 'cancelled' | 'print' | 'failed';

/**
 * Resolve the backend terminal state before applying the frontend's cancel intent.
 *
 * Cancellation is a request, not proof that the output was discarded. A job that
 * already committed a complete PDF wins the race and must be reported as success.
 */
export function pdfTerminalOutcome(
  status: Pick<PdfExportStatus, 'done' | 'phase' | 'outputPath' | 'bytesWritten' | 'errorCode'>,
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
  if (status.phase === 'failed' && status.errorCode === 'pdf_engine_download_failed') {
    return cancelRequested ? 'cancelled' : 'print';
  }
  return 'failed';
}
