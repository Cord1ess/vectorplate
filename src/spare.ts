/** The worker's own code as text, filled in by the build. Only loaded when its file cannot be. */
declare const WORKER_CODE: string | undefined;
export const workerCode = typeof WORKER_CODE === 'string' ? WORKER_CODE : '';
