"use client";

import { useCallback, useRef, useState } from "react";
import { useRouter } from "next/navigation";

// Sends originals to the Portfolio album in Immich, unmodified, in chunks
// small enough for Vercel's 4.5 MB request cap. See api/gallery-upload.ts.

const API = "/api/admin/gallery/upload";
const MAX_CHUNK = 4 * 1024 * 1024;
const MAX_ATTEMPTS = 4;

type Row = { name: string; status: string; state: "busy" | "done" | "dup" | "failed" };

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

async function uploadFile(file: File, onProgress: (fraction: number) => void) {
  const stamp = new Date(file.lastModified || Date.now()).toISOString();
  const query = new URLSearchParams({
    filename: file.name,
    fileCreatedAt: stamp,
    fileModifiedAt: stamp,
    size: String(file.size),
  });
  const started = await send(`${API}?${query}`, {
    method: "POST",
    headers: { "Content-Type": file.type || "application/octet-stream" },
  });
  if (!started.ok) throw new Error(await errorText(started));
  const { id, chunkSize } = (await started.json()) as { id?: string; chunkSize?: number };
  if (!id || !chunkSize) throw new Error("Upload service gave no upload id");
  const size = Math.min(chunkSize, MAX_CHUNK);

  let finished = false;
  try {
    for (let offset = 0; ; ) {
      const res = await send(`${API}/${id}?offset=${offset}`, {
        method: "PUT",
        headers: { "Content-Type": "application/octet-stream" },
        body: file.slice(offset, offset + size),
      });
      // 409 carries the offset the service already has; carry on from there.
      if (!res.ok && res.status !== 409) throw new Error(await errorText(res));
      const reply = (await res.json()) as { offset?: number; status?: string };
      if (reply.status) {
        finished = true;
        onProgress(1);
        return reply.status; // "created" | "duplicate"
      }
      if (typeof reply.offset !== "number") throw new Error("Unexpected reply from upload service");
      offset = reply.offset;
      onProgress(offset / file.size);
    }
  } finally {
    if (!finished) fetch(`${API}/${id}`, { method: "DELETE" }).catch(() => {});
  }
}

export default function GalleryUploader() {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);

  const handleFiles = useCallback(
    async (files: FileList | File[]) => {
      const list = Array.from(files).filter(
        (f) => f.type.startsWith("image/") || /\.(heic|heif|dng|raw|cr2|cr3|nef|arw)$/i.test(f.name),
      );
      if (list.length === 0 || busy) return;
      setBusy(true);
      setRows(list.map((f) => ({ name: f.name, status: "waiting", state: "busy" })));
      const update = (i: number, row: Partial<Row>) =>
        setRows((prev) => prev.map((r, j) => (j === i ? { ...r, ...row } : r)));

      let added = 0;
      for (let i = 0; i < list.length; i++) {
        try {
          update(i, { status: "uploading 0%" });
          const result = await uploadFile(list[i], (p) =>
            update(i, { status: `uploading ${Math.round(p * 100)}%` }),
          );
          if (result === "duplicate") {
            update(i, { status: "already in Immich", state: "dup" });
          } else {
            added++;
            update(i, { status: "added", state: "done" });
          }
        } catch (error) {
          update(i, { status: error instanceof Error ? error.message : "failed", state: "failed" });
        }
      }
      setBusy(false);
      if (added > 0) router.refresh();
    },
    [busy, router],
  );

  return (
    <div style={{ marginBottom: "1.5rem" }}>
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          handleFiles(e.dataTransfer.files);
        }}
        onClick={() => !busy && inputRef.current?.click()}
        style={{
          border: `2px dashed ${dragOver ? "var(--fg)" : "var(--border-light)"}`,
          background: dragOver ? "var(--bg-secondary)" : "transparent",
          borderRadius: "var(--radius-sm)",
          padding: "2rem",
          textAlign: "center",
          cursor: busy ? "progress" : "pointer",
          fontFamily: "var(--font-sans)",
          fontSize: "0.8rem",
          color: "var(--muted)",
          transition: "background 0.15s, border-color 0.15s",
        }}
      >
        {busy
          ? "Uploading…"
          : "Drag photos here, or click to choose. Originals are uploaded as-is to the Portfolio album in Immich."}
        <input
          ref={inputRef}
          type="file"
          accept="image/*,.heic,.heif,.dng"
          multiple
          hidden
          onChange={(e) => {
            if (e.target.files) handleFiles(e.target.files);
            e.target.value = "";
          }}
        />
      </div>

      {rows.length > 0 && (
        <ul style={{ listStyle: "none", padding: 0, margin: "1rem 0 0" }}>
          {rows.map((r, i) => (
            <li
              key={i}
              style={{
                fontFamily: "var(--font-sans)",
                fontSize: "0.75rem",
                color: r.state === "failed" ? "var(--danger)" : "var(--muted)",
                padding: "0.2rem 0",
              }}
            >
              {r.state === "done" ? "✓" : r.state === "dup" ? "=" : r.state === "failed" ? "✕" : "…"}{" "}
              {r.name} — {r.status}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
