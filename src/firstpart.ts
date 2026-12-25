/**
 * The first request for a file on the web. When the worker still has to come, the page makes it and hands the reply on:
 * the file and the worker are then on their way at once.
 */

/** A file up to this size is read whole. Its parts would be most of it, and each would be waited for. */
export const SMALL = 2 << 20;

export const askPart = (url: string, from: number, to: number, init?: RequestInit): Promise<Response> =>
  fetch(url, { ...init, headers: { Range: `bytes=${from}-${to - 1}` } });

/** A reply on its way to the worker. One without a body stands for none, and then the worker asks by itself. */
export interface Reply {
  status?: number;
  headers?: [string, string][];
  body?: ReadableStream<Uint8Array> | null;
}
export const replyFrom = ({ status, headers, body }: Reply): Response | undefined =>
  body ? new Response(body, { status: status!, headers: headers! }) : undefined;

/** Whether this browser can hand a reply on while it comes in. */
function canHandOn(): boolean {
  try {
    const body = new ReadableStream();
    structuredClone(body, { transfer: [body] });
    return true;
  } catch {
    return false;
  }
}

/** Asks for the file, where that can be handed on. `off` calls it off. */
export function askAhead(url: string): { reply: Promise<Reply>; off: () => void } | undefined {
  if (!canHandOn()) return undefined;
  const call = new AbortController();
  const reply = askPart(url, 0, SMALL, { signal: call.signal }).then(
    ({ ok, status, headers, body }) => (ok ? { status, headers: [...headers], body } : {}),
    () => ({}),
  );
  return { reply, off: () => call.abort() };
}
