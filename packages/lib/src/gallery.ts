// The photography gallery is an Immich album ("Portfolio") on the home NAS,
// published through an Immich share link. Immich Public Proxy serves that one
// share at https://photos.mtosity.com/share/<key>; nothing else in Immich is
// exposed through it. To add or remove a photo, edit the album in Immich.
//
// The share page embeds its item list (id, pixel size, capture date) as JSON
// in <script id="ipp-init">, which is what we read here: no API key needed,
// and the justified grid gets dimensions before a single image byte arrives.

export interface GalleryImage {
  id: string;
  /** The untouched original. Pages show it through next/image, which resizes
   *  it per device; never use it as a plain <img> (originals can be 20+ MB). */
  src: string;
  /** Immich's small webp thumbnail (250 px), for admin lists. */
  thumb: string;
  alt: string;
  takenTime: number;
  width?: number;
  height?: number;
}

/** Cache tag on the album fetch; admin uploads expire it. */
export const GALLERY_TAG = "gallery";

export const GALLERY_BASE_URL =
  process.env.GALLERY_BASE_URL || "https://photos.mtosity.com";

/** Immich album that holds the gallery, for "manage in Immich" links. */
export const GALLERY_ALBUM_URL =
  process.env.GALLERY_ALBUM_URL ||
  `${GALLERY_BASE_URL}/albums/6b4376e4-dacc-41c3-8d75-459235d70974`;

// Images inside notes and blog posts live in a second album ("Notes"),
// published by its own share link (NOTES_SHARE_KEY). A note stores the
// original's URL wrapped in the site's image optimizer, so readers get a
// 1920px q90 copy instead of a 20 MB original in a plain <img>.
const NOTE_IMAGE_WIDTH = 1920;
const NOTE_IMAGE_QUALITY = 90; // must be listed in images.qualities
// The serving host (mtosity.com 308-redirects here), so no hop per image.
const NOTE_IMAGE_HOST = "https://www.mtosity.com";

export function noteImageUrl(assetId: string): string {
  const key = process.env.NOTES_SHARE_KEY;
  if (!key) throw new Error("NOTES_SHARE_KEY is not set");
  const original = `${GALLERY_BASE_URL}/share/photo/${key}/${assetId}/original`;
  return `${NOTE_IMAGE_HOST}/_next/image?url=${encodeURIComponent(original)}&w=${NOTE_IMAGE_WIDTH}&q=${NOTE_IMAGE_QUALITY}`;
}

interface IppItem {
  id: string;
  type: string;
  width?: number;
  height?: number;
  fileCreatedAt?: string;
  localDateTime?: string;
}

const INIT_RE =
  /<script type="application\/json" id="ipp-init">([\s\S]*?)<\/script>/;

export async function listGalleryImages(): Promise<GalleryImage[]> {
  const key = process.env.GALLERY_SHARE_KEY;
  if (!key) throw new Error("GALLERY_SHARE_KEY is not set");

  // `next` is Next.js's fetch extension (this package has no Next types).
  const init: RequestInit & { next?: { revalidate?: number; tags?: string[] } } = {
    // Album edits show up within 5 minutes (matches the page's ISR window);
    // admin uploads expire the tag so theirs show up at once.
    next: { revalidate: 300, tags: [GALLERY_TAG] },
    signal: AbortSignal.timeout(15_000),
  };
  const res = await fetch(`${GALLERY_BASE_URL}/share/${key}`, init);
  if (!res.ok) throw new Error(`Gallery share returned ${res.status}`);

  const html = await res.text();
  const match = INIT_RE.exec(html);
  if (!match) {
    // Usually something in front of the proxy (Cloudflare Access login, a
    // bot challenge) answered instead; say which page we actually got.
    const title = /<title>([^<]*)<\/title>/i.exec(html)?.[1]?.trim();
    const host = new URL(res.url || GALLERY_BASE_URL).host;
    throw new Error(
      `Gallery share page has no ipp-init data (got ${host}, title "${title ?? "?"}")`,
    );
  }
  const { items = [] } = JSON.parse(match[1]) as { items?: IppItem[] };

  const photo = (id: string, size: string) =>
    `${GALLERY_BASE_URL}/share/photo/${key}/${id}/${size}`;

  const images = items
    .filter((item) => item.type === "IMAGE")
    .map((item) => ({
      id: item.id,
      src: photo(item.id, "original"),
      thumb: photo(item.id, "thumbnail"),
      alt: "Photo",
      takenTime: new Date(item.localDateTime || item.fileCreatedAt || 0).getTime(),
      ...(item.width && item.height
        ? { width: item.width, height: item.height }
        : {}),
    }));

  images.sort((a, b) => b.takenTime - a.takenTime);
  return images;
}
