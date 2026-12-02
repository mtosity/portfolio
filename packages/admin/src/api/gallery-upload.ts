import { NextResponse } from "next/server";
import { revalidatePath, revalidateTag } from "next/cache";
import {
  GALLERY_BASE_URL,
  GALLERY_TAG,
  listNoteImageIds,
  noteImageUrl,
} from "@mtosity/lib/gallery";
import { isAdmin } from "./guard";

// Admin photo uploads go to an Immich album, byte-for-byte
// (originals are never resized or re-encoded). Vercel caps a request body at
// 4.5 MB, so the browser sends each file in 4 MB chunks to these routes, and
// they relay every chunk to Immich Public Proxy's upload service
// (photos.mtosity.com/upload), which streams the reassembled file into Immich.
//
// Every call carries `album`:
//   gallery (default) -> "Portfolio", the /photography page
//   notes             -> "Notes", images inside notes and blog posts
//
// The upload service only accepts files for a share link that allows uploads:
// GALLERY_UPLOAD_KEY / NOTES_UPLOAD_KEY are secret share links of those albums
// (the public view keys cannot upload). Cloudflare Access lets only the
// GALLERY_UPLOAD_ACCESS_ID/SECRET service token reach /upload.
//
// Protocol (IPP upload service 4.x, chunked):
//   POST ?filename&fileCreatedAt&fileModifiedAt  (whole file, <= 4 MiB)  -> { status }
//   POST start?filename&fileCreatedAt&fileModifiedAt&size  -> { id, chunkSize }
//   PUT  <id>?offset=N  (chunk bytes)  -> { offset } | final { status }
//   DELETE <id>  aborts; a 409 carries the offset to continue from.
// For album=notes the final reply also carries `id` and `url` (the image's
// public URL). The upload service never reveals asset ids, so the client marks
// its last chunk with `last=1` and this route lists the album just before and
// after relaying it: the new id is the one that appeared. Uploads are one at a
// time (single owner), so the diff is unambiguous. A file that is already in
// the album adds nothing, and the reply is a 422 saying so.

type Album = "gallery" | "notes";

function albumOf(req: Request): Album | null {
  const album = new URL(req.url).searchParams.get("album") || "gallery";
  return album === "gallery" || album === "notes" ? album : null;
}

function upstreamBase(album: Album) {
  const name = album === "notes" ? "NOTES_UPLOAD_KEY" : "GALLERY_UPLOAD_KEY";
  const key = process.env[name];
  if (!key) throw new Error(`${name} is not set`);
  return `${GALLERY_BASE_URL}/upload/share/${encodeURIComponent(key)}/upload`;
}

// Immich Public Proxy caches each share's album listing for
// ipp.shareCacheTime (2 s on ovh-nas), so a new image can take that long to
// show up in it. Poll a little past that before deciding nothing was added.
const LISTING_POLL_MS = 1_000;
const LISTING_POLLS = 8;

async function waitForNewImages(before: Set<string>) {
  for (let poll = 0; poll < LISTING_POLLS; poll++) {
    const added = [...(await listNoteImageIds())].filter((asset) => !before.has(asset));
    if (added.length > 0) return added;
    await new Promise((r) => setTimeout(r, LISTING_POLL_MS));
  }
  return [];
}

function badAlbum() {
  return NextResponse.json({ error: "album must be gallery or notes" }, { status: 400 });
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
const NO_STORE = { "Cache-Control": "no-store" };

/** Our own failures. 500, not 502: Cloudflare in front of the site swaps a
 *  502 body for its own error page, which would hide the message. */
function failed(what: string, error: unknown) {
  console.error(`Gallery upload ${what} failed:`, error);
  const reason = error instanceof Error ? error.message : String(error);
  return NextResponse.json({ error: `Upload ${what} failed: ${reason}` }, { status: 500 });
}

/**
 * Turn the upload service's final answer ({ status }) into ours. Gallery:
 * refresh the pages that show it. Notes: find the image the upload added
 * (`before` is the album listing taken just before the bytes went up).
 */
async function finish(album: Album, response: NextResponse, before: Set<string> | null) {
  const reply = (await response.clone().json().catch(() => null)) as { status?: string } | null;
  if (!reply?.status) return response;
  if (album === "gallery") {
    revalidateTag(GALLERY_TAG, { expire: 0 });
    revalidatePath("/photography");
    revalidatePath("/admin/photography");
    return response;
  }
  if (!before) {
    return NextResponse.json(
      { error: "Uploaded, but the last chunk was not marked last=1, so its URL is unknown" },
      { status: 400, headers: NO_STORE },
    );
  }
  const added = await waitForNewImages(before);
  if (added.length !== 1) {
    return NextResponse.json(
      {
        error:
          added.length === 0
            ? "This image is already in the Notes album; reuse its URL from the note it is in"
            : "Several images reached the Notes album at once; upload again one at a time",
      },
      { status: 422, headers: NO_STORE },
    );
  }
  return NextResponse.json(
    { status: reply.status, id: added[0], url: noteImageUrl(added[0]) },
    { headers: NO_STORE },
  );
}

// POST /api/admin/gallery/upload?album=&filename=&size=…
//   - without `single`: open a chunked upload ({ id, chunkSize }).
//   - with `single=1`: the body is the whole file (at most the service's
//     chunk size, 4 MiB; it refuses to chunk anything smaller) and the reply
//     is the final answer.
export async function startUpload(req: Request) {
  if (!(await isAdmin())) return unauthorized();
  const album = albumOf(req);
  if (!album) return badAlbum();
  const incoming = new URL(req.url).searchParams;
  const query = new URLSearchParams();
  for (const field of QUERY_FIELDS) {
    const value = incoming.get(field);
    if (value) query.set(field, value);
  }
  if (!query.get("filename") || !query.get("size")) {
    return NextResponse.json({ error: "filename and size are required" }, { status: 400 });
  }
  const contentType = req.headers.get("content-type") || "application/octet-stream";

  if (incoming.get("single") !== "1") {
    try {
      const upstream = await fetch(`${upstreamBase(album)}/start?${query}`, {
        method: "POST",
        headers: upstreamHeaders(contentType),
        redirect: "manual",
        cache: "no-store",
      });
      return relay(upstream);
    } catch (error) {
      return failed("start", error);
    }
  }

  try {
    const before = album === "notes" ? await listNoteImageIds() : null;
    const body = await req.arrayBuffer();
    query.delete("size"); // the single-request endpoint reads Content-Length
    const upstream = await fetch(`${upstreamBase(album)}?${query}`, {
      method: "POST",
      headers: upstreamHeaders(contentType),
      body,
      redirect: "manual",
      cache: "no-store",
    });
    const response = await relay(upstream);
    return upstream.ok ? finish(album, response, before) : response;
  } catch (error) {
    return failed("request", error);
  }
}

const ID_PATTERN = /^[0-9a-f]{32}$/;

// PUT /api/admin/gallery/upload/<id>?album=&offset=N[&last=1] — relay one chunk.
export async function sendChunk(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await isAdmin())) return unauthorized();
  const album = albumOf(req);
  if (!album) return badAlbum();
  const { id } = await params;
  const search = new URL(req.url).searchParams;
  const offset = search.get("offset");
  if (!ID_PATTERN.test(id) || !offset || !/^\d+$/.test(offset)) {
    return NextResponse.json({ error: "Bad upload id or offset" }, { status: 400 });
  }
  try {
    const before =
      album === "notes" && search.get("last") === "1" ? await listNoteImageIds() : null;
    // Chunks are at most 4 MB, so buffering one is fine (and gives the
    // upload service an exact Content-Length).
    const body = await req.arrayBuffer();
    const upstream = await fetch(`${upstreamBase(album)}/${id}?offset=${offset}`, {
      method: "PUT",
      headers: upstreamHeaders("application/octet-stream"),
      body,
      redirect: "manual",
      cache: "no-store",
    });
    const response = await relay(upstream);
    return upstream.ok ? finish(album, response, before) : response;
  } catch (error) {
    return failed("chunk", error);
  }
}

// DELETE /api/admin/gallery/upload/<id> — abandon an upload.
export async function abortUpload(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await isAdmin())) return unauthorized();
  const album = albumOf(req);
  if (!album) return badAlbum();
  const { id } = await params;
  if (!ID_PATTERN.test(id)) return NextResponse.json({ error: "Bad upload id" }, { status: 400 });
  try {
    const upstream = await fetch(`${upstreamBase(album)}/${id}`, {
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
