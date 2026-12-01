import Image from "next/image";
import { GALLERY_ALBUM_URL, listGalleryImages } from "@mtosity/lib/gallery";
import GalleryUploader from "../components/GalleryUploader";

// The gallery is the "Portfolio" album in Immich (photos.mtosity.com). Uploads
// here go into that album as untouched originals and show up at once; remove
// photos in Immich (the site picks that up within 5 minutes).
async function getPhotos() {
  try {
    return await listGalleryImages();
  } catch {
    return null;
  }
}

export default async function AdminPhotography() {
  const photos = await getPhotos();
  const text = { fontFamily: "var(--font-sans)", fontSize: "0.8rem", color: "var(--muted)" };

  return (
    <div>
      <div style={{ display: "flex", alignItems: "baseline", gap: "1rem", marginBottom: "1.5rem" }}>
        <h1
          style={{
            fontFamily: "var(--font-heading)",
            fontSize: "2rem",
            fontWeight: 600,
            margin: 0,
          }}
        >
          Photography
        </h1>
        <span style={{ flex: 1 }} />
        {photos && (
          <span style={{ ...text, fontSize: "0.75rem" }}>
            {photos.length} photo{photos.length === 1 ? "" : "s"}
          </span>
        )}
      </div>

      <GalleryUploader />

      <p style={{ ...text, marginBottom: "1.5rem" }}>
        Photos live in the Portfolio album in Immich. To remove or reorder
        them, use Immich (phone app or web); the gallery updates within 5
        minutes.{" "}
        <a href={GALLERY_ALBUM_URL} target="_blank" rel="noreferrer" style={{ color: "var(--fg)" }}>
          Open album in Immich →
        </a>
      </p>

      {photos === null ? (
        <p style={{ ...text, color: "var(--danger)" }}>Could not reach the Immich share.</p>
      ) : (
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))",
            gap: "0.75rem",
          }}
        >
          {photos.map((p) => (
            <div
              key={p.id}
              style={{
                position: "relative",
                aspectRatio: "1 / 1",
                border: "1px solid var(--border-light)",
                borderRadius: "var(--radius-sm)",
                overflow: "hidden",
                background: "var(--bg-secondary)",
              }}
            >
              <Image
                src={p.src.replace(/\/preview$/, "/thumbnail")}
                alt={p.alt}
                fill
                sizes="150px"
                unoptimized
                loading="lazy"
                style={{ objectFit: "cover" }}
              />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
