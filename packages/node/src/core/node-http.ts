/**
 * Turns a Node.js request (Express, Fastify) into a Web `Request` for the proxy, and writes the
 * proxy's `Response` back. No Node.js imports: only the shapes these frameworks hand over.
 */

/** Node's `IncomingHttpHeaders`. */
export type NodeHeaders = Readonly<Record<string, string | readonly string[] | undefined>>;

/** A readable request stream: Node's `IncomingMessage`. */
export interface NodeBodyStream {
  on(event: "data", listener: (chunk: Uint8Array | string) => void): unknown;
  on(event: "end", listener: () => void): unknown;
  on(event: "error", listener: (error: unknown) => void): unknown;
}

/** The collector refuses bodies over 256 KB; never hold more than one byte past that. */
export const BODY_LIMIT = 256 * 1024;

export function webHeaders(headers: NodeHeaders): Headers {
  const out = new Headers();
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined || name.startsWith(":")) continue;
    out.set(name, typeof value === "string" ? value : value.join(", "));
  }
  return out;
}

/**
 * Reads a request body, stopping one byte past the limit (the proxy then answers 413).
 */
export function readBody(stream: NodeBodyStream): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const chunks: Uint8Array[] = [];
    let size = 0;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      const body = new Uint8Array(Math.min(size, BODY_LIMIT + 1));
      let offset = 0;
      for (const chunk of chunks) {
        const part = chunk.subarray(0, body.length - offset);
        body.set(part, offset);
        offset += part.length;
        if (offset >= body.length) break;
      }
      resolve(body);
    };
    stream.on("data", (chunk) => {
      if (done) return;
      const bytes = typeof chunk === "string" ? new TextEncoder().encode(chunk) : chunk;
      chunks.push(bytes);
      size += bytes.length;
      if (size > BODY_LIMIT) finish();
    });
    stream.on("end", finish);
    stream.on("error", (error) => {
      if (!done) {
        done = true;
        reject(error);
      }
    });
  });
}

/** A body a parser already read, as bytes again. Objects (parsed JSON) are serialized back. */
export function parsedBody(body: unknown): Uint8Array | undefined {
  if (body instanceof Uint8Array) return body;
  if (typeof body === "string") return new TextEncoder().encode(body);
  if (body !== undefined && body !== null && typeof body === "object") {
    return new TextEncoder().encode(JSON.stringify(body));
  }
  return undefined;
}

/** The status, headers, and body of the proxy's answer, ready for a Node.js response. */
export async function nodeResponse(response: Response): Promise<{
  status: number;
  headers: [string, string][];
  body: Uint8Array;
}> {
  const headers: [string, string][] = [];
  response.headers.forEach((value, name) => {
    headers.push([name, value]);
  });
  return {
    status: response.status,
    headers,
    body: new Uint8Array(await response.arrayBuffer()),
  };
}
