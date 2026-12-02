// Sends an original to an Immich album, unmodified: whole if it is at most
// 4 MiB, otherwise in chunks small enough for Vercel's 4.5 MB request cap. See api/gallery-upload.ts. Used by the
// gallery uploader and by the rich-text editors' image button.

export type UploadAlbum = "gallery" | "notes";
export type UploadResult = { status: "created" | "duplicate"; id: string; url?: string };

const API = "/api/admin/gallery/upload";
const MAX_CHUNK = 4 * 1024 * 1024;
const MAX_ATTEMPTS = 4;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** fetch with retries for network errors, 429 (Retry-After) and 5xx. */
async function send(url: string, init: RequestInit): Promise<Response> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const res = await fetch(url, init);
      if (res.status === 429) {
        const seconds = Number(res.headers.get("Retry-After")) || 2 ** attempt;
        await sleep(seconds * 1000);
        continue;
      }
      if (res.status >= 500 && attempt < MAX_ATTEMPTS) {
        await sleep(1000 * 2 ** (attempt - 1));
        continue;
      }
      return res;
    } catch (error) {
      lastError = error;
      await sleep(1000 * 2 ** (attempt - 1));
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Upload failed");
}

async function errorText(res: Response) {
  const body = (await res.json().catch(() => null)) as { error?: string; message?: string } | null;
  return body?.error || body?.message || `HTTP ${res.status}`;
}

export async function uploadFile(
  file: File,
  album: UploadAlbum,
  onProgress: (fraction: number) => void = () => {},
): Promise<UploadResult> {
  const stamp = new Date(file.lastModified || Date.now()).toISOString();
  const query = new URLSearchParams({
    album,
    filename: file.name,
    fileCreatedAt: stamp,
    fileModifiedAt: stamp,
    size: String(file.size),
  });
  const contentType = file.type || "application/octet-stream";

  // The upload service only chunks files larger than its chunk size (4 MiB);
  // smaller ones go up whole, in one request that fits Vercel's 4.5 MB cap.
  if (file.size <= MAX_CHUNK) {
    const res = await send(`${API}?${query}&single=1`, {
      method: "POST",
      headers: { "Content-Type": contentType },
      body: file,
    });
    if (!res.ok) throw new Error(await errorText(res));
    onProgress(1);
    return (await res.json()) as UploadResult;
  }

  const started = await send(`${API}?${query}`, {
    method: "POST",
    headers: { "Content-Type": contentType },
  });
  if (!started.ok) throw new Error(await errorText(started));
  const { id, chunkSize } = (await started.json()) as { id?: string; chunkSize?: number };
  if (!id || !chunkSize) throw new Error("Upload service gave no upload id");
  const size = Math.min(chunkSize, MAX_CHUNK);

  let finished = false;
  try {
    for (let offset = 0; ; ) {
      const last = offset + size >= file.size ? "&last=1" : "";
      const res = await send(`${API}/${id}?album=${album}&offset=${offset}${last}`, {
        method: "PUT",
        headers: { "Content-Type": "application/octet-stream" },
        body: file.slice(offset, offset + size),
      });
      // 409 carries the offset the service already has; carry on from there.
      if (!res.ok && res.status !== 409) throw new Error(await errorText(res));
      const reply = (await res.json()) as { offset?: number } & Partial<UploadResult>;
      if (reply.status) {
        finished = true;
        onProgress(1);
        return reply as UploadResult;
      }
      if (typeof reply.offset !== "number") throw new Error("Unexpected reply from upload service");
      offset = reply.offset;
      onProgress(offset / file.size);
    }
  } finally {
    if (!finished) fetch(`${API}/${id}?album=${album}`, { method: "DELETE" }).catch(() => {});
  }
}

