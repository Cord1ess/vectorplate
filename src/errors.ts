/** Why a design cannot be shown, for a page that wants to answer in its own words. More may come, so keep a general answer too. */
export type ErrorCode =
  /** The file cannot be fetched or read. */
  | 'unreachable'
  /** It is neither an Illustrator file nor an EPS. */
  | 'not-a-design'
  /** An `.ai` that was saved without Illustrator's own data, so only a PDF is in it. */
  | 'no-editing-data'
  /** Too little of it is left to show. */
  | 'damaged'
  /** It unpacks to more than a browser can hold. */
  | 'too-large'
  /** The program in it does not end within reason. */
  | 'too-slow'
  /** The browser lacks a part that is needed. */
  | 'old-browser'
  /** The worker did not start: its file is missing or the site's rules forbid it. */
  | 'no-worker'
  /** It opened, but drawing it failed or the browser ended its worker, mostly for want of memory. */
  | 'stopped'
  /** Anything else. */
  | 'unknown';

/** An error whose message is meant for the person looking. */
export class DesignError extends Error {
  constructor(
    message: string,
    readonly code: ErrorCode,
  ) {
    super(message);
  }
}
