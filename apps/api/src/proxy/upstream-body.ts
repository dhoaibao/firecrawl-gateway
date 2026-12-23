/**
 * Bun 1.5.0's `fetch` ends a compressed body that was cut short as if it were complete. On Bun the
 * gateway therefore asks for the bytes as sent and decompresses them with `node:zlib`, which fails
 * instead. Node's `fetch` keeps decompressing by itself.
 */
import { PassThrough, Readable, pipeline, type Transform } from "node:stream";
import zlib from "node:zlib";

/** A zlib header names method 8 and is a multiple of 31; some servers send `deflate` without one. */
function hasZlibHeader(chunk: Buffer): boolean {
  return (chunk[0] & 0x0f) === 8 && (chunk.length < 2 || chunk.readUInt16BE(0) % 31 === 0);
}

const decoders: Record<string, (firstChunk: Buffer) => Transform> = {
  gzip: () => zlib.createGunzip(),
  "x-gzip": () => zlib.createGunzip(),
  deflate: (chunk) => (hasZlibHeader(chunk) ? zlib.createInflate() : zlib.createInflateRaw()),
  br: () => zlib.createBrotliDecompress(),
  zstd: () => zlib.createZstdDecompress(),
};

function decompress(
  body: ReadableStream<Uint8Array>,
  encoding: string,
): ReadableStream<Uint8Array> {
  const source = Readable.fromWeb(body as unknown as Parameters<typeof Readable.fromWeb>[0]);
  const output = new PassThrough();
  let empty = true;
  source.once("error", (error) => output.destroy(error));
  // The decoder is only built once there is a byte to decode: an empty body is complete as it is,
  // and `deflate` needs the first byte to pick its format.
  source.once("data", (first: Buffer) => {
    empty = false;
    source.pause();
    const decoder = decoders[encoding](first);
    decoder.write(first);
    // `output` has to be in the pipeline: with the decoder last, it reports success before zlib
    // has checked that the input was complete. A failure destroys `output` with that error.
    pipeline(source, decoder, output, () => undefined);
  });
  source.once("end", () => {
    if (empty) output.end();
  });
  // Also covers a reader that gives up: it stops the upstream transfer.
  output.once("close", () => source.destroy());
  return Readable.toWeb(output) as unknown as ReadableStream<Uint8Array>;
}

/** The decoded body, or the body as is when there is nothing this module can decode. */
function decodedBody(response: Response): ReadableStream<Uint8Array> | null {
  const encodings = (response.headers.get("content-encoding") ?? "")
    .split(",")
    .map((token) => token.trim().toLowerCase())
    .filter((token) => token && token !== "identity");
  if (!response.body || !encodings.every((token) => Object.hasOwn(decoders, token)))
    return response.body;
  // Listed in the order they were applied, so undone from the last one.
  return encodings.reduceRight(decompress, response.body);
}

/** `fetch`, with a body that errors when the upstream's compressed bytes are incomplete. */
export async function fetchUpstream(
  url: string,
  init: RequestInit & { headers: Record<string, string> },
): Promise<{ response: Response; body: ReadableStream<Uint8Array> | null }> {
  if (!process.versions.bun) {
    const response = await fetch(url, init);
    return { response, body: response.body };
  }
  // `decompress: false` also drops the `accept-encoding` that `fetch` would otherwise send.
  const headers = { "accept-encoding": "gzip, deflate, br, zstd", ...init.headers };
  const response = await fetch(url, { ...init, headers, decompress: false } as RequestInit);
  return { response, body: decodedBody(response) };
}
