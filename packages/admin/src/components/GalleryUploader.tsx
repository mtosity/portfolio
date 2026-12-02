"use client";

import { useCallback, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { uploadFile } from "./chunkedUpload";

type Row = { name: string; status: string; state: "busy" | "done" | "dup" | "failed" };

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
          const { status } = await uploadFile(list[i], "gallery", (p) =>
            update(i, { status: `uploading ${Math.round(p * 100)}%` }),
          );
          if (status === "duplicate") {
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
