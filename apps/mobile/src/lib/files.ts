// Files the host serves, kept on this phone: an attachment's name is its content's hash, so one
// fetched once is never fetched again.
import { Directory, File, FileMode, Paths } from "expo-file-system";
import { activeHostId } from "~/lib/subspace/hosts";

const loading = new Map<string, Promise<string>>();

function folder(kind: string): Directory {
  const directory = new Directory(Paths.cache, "host", activeHostId() ?? "none", kind);
  if (!directory.exists) directory.create({ intermediates: true, idempotent: true });
  return directory;
}

/**
 * The local URI of `name` among the active host's `kind` files, loading it when the cache has none
 * or `fresh` asks for it anew. Two callers of one file share one load.
 */
export function cachedFile(
  kind: string,
  name: string,
  load: () => Promise<ArrayBuffer>,
  fresh = false,
): Promise<string> {
  const key = `${activeHostId()}/${kind}/${name}`;
  const pending = loading.get(key);
  if (pending) return pending;
  const task = (async () => {
    const file = new File(folder(kind), name);
    if (file.exists && !fresh) return file.uri;
    const bytes = new Uint8Array(await load());
    if (file.exists) file.delete();
    file.create();
    file.write(bytes);
    return file.uri;
  })().finally(() => loading.delete(key));
  loading.set(key, task);
  return task;
}

/**
 * As `cachedFile`, for a file too big to hold whole, such as her model: its body is written as it
 * arrives, beside the name it takes once all `size` bytes of it are here.
 */
export function cachedStream(
  kind: string,
  name: string,
  size: number,
  open: () => Promise<ReadableStream<Uint8Array>>,
): Promise<string> {
  const key = `${activeHostId()}/${kind}/${name}`;
  const pending = loading.get(key);
  if (pending) return pending;
  const task = (async () => {
    const file = new File(folder(kind), name);
    if (file.exists && file.size === size) return file.uri;
    const part = new File(folder(kind), `${name}.part`);
    if (part.exists) part.delete();
    part.create();
    const handle = part.open(FileMode.WriteOnly);
    let written = 0;
    try {
      const reader = (await open()).getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        await handle.writeBytes(value);
        written += value.byteLength;
      }
    } catch (error) {
      handle.close();
      part.delete();
      throw error;
    }
    handle.close();
    if (written !== size) {
      part.delete();
      throw new Error("The file stopped short");
    }
    if (file.exists) file.delete();
    part.move(file);
    return file.uri;
  })().finally(() => loading.delete(key));
  loading.set(key, task);
  return task;
}

/** The bytes of a file on this phone, such as a picked photo. */
export async function readLocalFile(uri: string): Promise<Uint8Array> {
  return await new File(uri).bytes();
}
