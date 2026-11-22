// The application owns the structured message protocol for this worker.
const scope = self as typeof self & { Prism?: { disableWorkerMessageHandler?: boolean } };
scope.Prism ??= {};
scope.Prism.disableWorkerMessageHandler = true;
