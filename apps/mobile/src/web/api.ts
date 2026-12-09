// The web app's API client (apps/web/src/lib/api.ts) as this app has it: the same calls, carried by
// the active host's Subspace tunnel instead of fetch. Metro bundles this file in that one's place,
// so the web app's chat and task modules run here unchanged (metro.config.js).
import type { MuxHttpResponse } from "@eidolon/subspace/protocol";
import { SubspaceConnectError } from "@eidolon/subspace/tunnel";
import { tunnel } from "~/lib/subspace/hosts";
import { readBytes } from "~/lib/wire";
import type {
  ClientErrorCode,
  ErrorCode,
  JsonRoute,
  LocalApi,
  RawRoute,
  Route,
} from "../../../web/src/lib/api";

export type * from "../../../web/src/lib/api";

export const CLIENT_ERROR_CODES = ["unreachable", "bad-response"] as const;

export class ApiError extends Error {
  override readonly name = "ApiError";
  /** 0 when no response arrived. */
  readonly status: number;
  readonly code: ErrorCode | ClientErrorCode;
  /** A 5xx's: names the server's log line that says what went wrong. */
  readonly id: string | null;

  constructor(
    status: number,
    code: ErrorCode | ClientErrorCode,
    message: string,
    id: string | null = null,
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.id = id;
  }
}

/** The web app's guard against a write reaching another host; one phone talks to one host. */
export class StaleHostMutationError extends Error {
  override readonly name = "StaleHostMutationError";
}

export function asApiError(error: unknown): ApiError {
  return error instanceof ApiError ? error : new ApiError(0, "unreachable", String(error));
}

export function errorDetail(error: unknown): string | undefined {
  if (!(error instanceof Error)) return undefined;
  return error instanceof ApiError && error.id !== null
    ? `${error.message} (error ${error.id})`
    : error.message;
}

/** Bytes to upload, standing where the web app passes a Blob: React Native's can't be read back. */
export class Bytes {
  readonly bytes: Uint8Array;
  readonly type: string;

  constructor(bytes: Uint8Array, type: string) {
    this.bytes = bytes;
    this.type = type;
  }

  get size(): number {
    return this.bytes.byteLength;
  }

  /** As the web app's functions type their uploads. */
  asBlob(): Blob {
    return this as unknown as Blob;
  }
}

interface Loose {
  readonly params?: Readonly<Record<string, string>>;
  readonly query?: object;
  readonly body?: unknown;
  readonly signal?: AbortSignal;
}

type Spec<R extends Route> = LocalApi[R];
function urlOf(route: string, { params = {}, query = {} }: Loose = {}): string {
  const path = route
    .slice(route.indexOf(" ") + 1)
    .replace(/:(\w+)/g, (_, name: string) => encodeURIComponent(params[name] ?? ""));
  const search = Object.entries(query)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`)
    .join("&");
  return search ? `${path}?${search}` : path;
}

/** A route's path with its `:name` segments filled: what `fetchFile` and the like ask the host for. */
export function url(route: string, input?: Loose): string {
  return urlOf(route, input);
}

const decoder = () => new TextDecoder();

/** What a caller of `send` reads of fetch's Response. */
class TunnelResponse {
  readonly status: number;
  readonly statusText: string;
  readonly body: ReadableStream<Uint8Array> | null;
  readonly headers: { get(name: string): string | null };
  bodyUsed = false;

  constructor(res: MuxHttpResponse) {
    this.status = res.status;
    this.statusText = res.statusText;
    this.body = res.body;
    this.headers = {
      get: (name) =>
        res.headers.find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1] ?? null,
    };
  }

  get ok(): boolean {
    return this.status >= 200 && this.status < 300;
  }

  async bytes(): Promise<Uint8Array> {
    this.bodyUsed = true;
    return await readBytes(this.body);
  }

  async arrayBuffer(): Promise<ArrayBuffer> {
    const bytes = await this.bytes();
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  }

  async text(): Promise<string> {
    return decoder().decode(await this.bytes());
  }

  async json(): Promise<unknown> {
    return JSON.parse(await this.text());
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function errorFrom(response: TunnelResponse): Promise<ApiError> {
  const body: unknown = await response.json().catch(() => undefined);
  const error = isRecord(body) && isRecord(body.error) ? body.error : {};
  return new ApiError(
    response.status,
    typeof error.code === "string" ? (error.code as ErrorCode) : "bad-response",
    typeof error.message === "string" ? error.message : `HTTP ${response.status}`,
    typeof error.id === "string" ? error.id : null,
  );
}

/** One request, its route unchecked: for an answer `call` and `stream` can't read, such as a 204. */
export async function send(route: string, input: Loose = {}): Promise<Response> {
  const { body, signal } = input;
  const method = route.slice(0, route.indexOf(" "));
  const headers: [string, string][] = [];
  let payload: Uint8Array | string | null = null;
  if (body instanceof Bytes) {
    payload = body.bytes;
    headers.push(["content-type", body.type || "application/octet-stream"]);
  } else if (body !== undefined) {
    payload = JSON.stringify(body);
    headers.push(["content-type", "application/json"]);
  }
  let res: MuxHttpResponse;
  try {
    res = await tunnel().request({
      method,
      path: urlOf(route, input),
      headers,
      body: payload,
      signal,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ApiError(
      0,
      "unreachable",
      error instanceof SubspaceConnectError ? error.message : String(error),
    );
  }
  const response = new TunnelResponse(res);
  if (!response.ok) throw await errorFrom(response);
  return response as unknown as Response;
}

/** One JSON call: call("GET /api/local/chats/:id", { params: { id } }). */
export async function call<R extends JsonRoute>(
  route: R,
  input?: Loose,
): Promise<Spec<R>["response"]> {
  const response = await send(route, input);
  try {
    return (await response.json()) as Spec<R>["response"];
  } catch {
    throw new ApiError(response.status, "bad-response", "not JSON");
  }
}

/** A raw route's body, such as a reply's lines for readNdjson. */
export async function stream<R extends RawRoute>(
  route: R,
  input?: Loose,
): Promise<ReadableStream<Uint8Array>> {
  const response = await send(route, input);
  if (!response.body) throw new ApiError(response.status, "bad-response", "no body");
  return response.body;
}

/** A raw route's body whole, such as an attachment's bytes. */
export async function bytes<R extends RawRoute>(route: R, input?: Loose): Promise<ArrayBuffer> {
  const response = await send(route, input);
  try {
    return await response.arrayBuffer();
  } catch (error) {
    if (input?.signal?.aborted) throw error;
    throw new ApiError(response.status, "bad-response", "the body stopped short");
  }
}
