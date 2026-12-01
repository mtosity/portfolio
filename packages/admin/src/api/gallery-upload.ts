import { NextResponse } from "next/server";
import { revalidatePath, revalidateTag } from "next/cache";
import { GALLERY_BASE_URL, GALLERY_TAG } from "@mtosity/lib/gallery";
import { auth } from "../auth";

// Admin photo uploads go to the Portfolio album in Immich, byte-for-byte
// (originals are never resized or re-encoded). Vercel caps a request body at
// 4.5 MB, so the browser sends each file in 4 MB chunks to these routes, and
// they relay every chunk to Immich Public Proxy's upload service
// (photos.mtosity.com/upload), which streams the reassembled file into Immich.
//
// The upload service only accepts files for a share link that allows uploads:
// GALLERY_UPLOAD_KEY is a second, secret share link of the Portfolio album
// (the public gallery key cannot upload). Cloudflare Access lets only the
// GALLERY_UPLOAD_ACCESS_ID/SECRET service token reach /upload.
//
// Protocol (IPP upload service 4.x, chunked):
//   POST start?filename&fileCreatedAt&fileModifiedAt&size  -> { id, chunkSize }
//   PUT  <id>?offset=N  (chunk bytes)  -> { offset } | final { status, id }
//   DELETE <id>  aborts; a 409 carries the offset to continue from.

function upstreamBase() {
  const key = process.env.GALLERY_UPLOAD_KEY;
  if (!key) throw new Error("GALLERY_UPLOAD_KEY is not set");
  return `${GALLERY_BASE_URL}/upload/share/${encodeURIComponent(key)}/upload`;
}

function upstreamHeaders(contentType?: string | null): HeadersInit {
  const headers: Record<string, string> = {};
  if (contentType) headers["Content-Type"] = contentType;
  const id = process.env.GALLERY_UPLOAD_ACCESS_ID;
  const secret = process.env.GALLERY_UPLOAD_ACCESS_SECRET;
  if (id && secret) {
    headers["CF-Access-Client-Id"] = id;
    headers["CF-Access-Client-Secret"] = secret;
  }
  return headers;
}

/** Pass the upload service's answer through (status, JSON body, Retry-After). */
async function relay(upstream: Response) {
  const text = await upstream.text();
  const headers: Record<string, string> = { "Cache-Control": "no-store" };
  const retryAfter = upstream.headers.get("Retry-After");
  if (retryAfter) headers["Retry-After"] = retryAfter;
  const isJson = (upstream.headers.get("content-type") || "").includes("json");
  if (!isJson && !upstream.ok) {
    // e.g. a Cloudflare Access sign-in page: don't forward HTML to the client
    return NextResponse.json(
      { error: `Upload service answered ${upstream.status}` },
      { status: upstream.status === 200 ? 502 : upstream.status, headers },
    );
  }
  if (!isJson) {
    return NextResponse.json({ error: "Upload service did not answer with JSON" }, { status: 502, headers });
  }
  return new NextResponse(text, {
    status: upstream.status,
    headers: { ...headers, "Content-Type": "application/json" },
  });
}

function unauthorized() {
  return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
}

const QUERY_FIELDS = ["filename", "fileCreatedAt", "fileModifiedAt", "size"];

// POST /api/admin/gallery/upload — open a chunked upload for one file.
export async function startUpload(req: Request) {
  if (!(await auth())) return unauthorized();
  const incoming = new URL(req.url).searchParams;
  const query = new URLSearchParams();
  for (const field of QUERY_FIELDS) {
    const value = incoming.get(field);
    if (value) query.set(field, value);
  }
  if (!query.get("filename") || !query.get("size")) {
    return NextResponse.json({ error: "filename and size are required" }, { status: 400 });
  }
  try {
    const upstream = await fetch(`${upstreamBase()}/start?${query}`, {
      method: "POST",
      headers: upstreamHeaders(req.headers.get("content-type") || "application/octet-stream"),
      redirect: "manual",
      cache: "no-store",
    });
    return relay(upstream);
  } catch (error) {
    console.error("Gallery upload start failed:", error);
    return NextResponse.json({ error: "Could not reach the upload service" }, { status: 502 });
  }
}

const ID_PATTERN = /^[0-9a-f]{32}$/;

// PUT /api/admin/gallery/upload/<id>?offset=N — relay one chunk.
export async function sendChunk(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await auth())) return unauthorized();
  const { id } = await params;
  const offset = new URL(req.url).searchParams.get("offset");
  if (!ID_PATTERN.test(id) || !offset || !/^\d+$/.test(offset)) {
    return NextResponse.json({ error: "Bad upload id or offset" }, { status: 400 });
  }
  try {
    // Chunks are at most 4 MB, so buffering one is fine (and gives the
    // upload service an exact Content-Length).
    const body = await req.arrayBuffer();
    const upstream = await fetch(`${upstreamBase()}/${id}?offset=${offset}`, {
      method: "PUT",
      headers: upstreamHeaders("application/octet-stream"),
      body,
      redirect: "manual",
      cache: "no-store",
    });
    const response = await relay(upstream);
    if (upstream.ok) {
      // The last chunk answers with Immich's result: show the photo right away.
      const reply = (await response.clone().json().catch(() => null)) as { status?: string } | null;
      if (reply?.status) {
        revalidateTag(GALLERY_TAG, { expire: 0 });
        revalidatePath("/photography");
        revalidatePath("/admin/photography");
      }
    }
    return response;
  } catch (error) {
    console.error("Gallery upload chunk failed:", error);
    return NextResponse.json({ error: "Could not reach the upload service" }, { status: 502 });
  }
}

// DELETE /api/admin/gallery/upload/<id> — abandon an upload.
export async function abortUpload(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await auth())) return unauthorized();
  const { id } = await params;
  if (!ID_PATTERN.test(id)) return NextResponse.json({ error: "Bad upload id" }, { status: 400 });
  try {
    const upstream = await fetch(`${upstreamBase()}/${id}`, {
      method: "DELETE",
      headers: upstreamHeaders(),
      redirect: "manual",
      cache: "no-store",
    });
    return new NextResponse(null, { status: upstream.ok ? 204 : upstream.status });
  } catch {
    return new NextResponse(null, { status: 502 });
  }
}
