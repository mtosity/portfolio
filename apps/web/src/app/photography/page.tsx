import { listGalleryImages, type GalleryImage } from "@mtosity/lib/gallery";
import PhotographyGallery from "@/components/PhotographyGallery";

// ISR: the gallery only changes when the Immich album changes; serve a cached
// HTML shell with photo data inlined instead of a client-side fetch + spinner.
export const revalidate = 300;

export default async function Photography() {
  let photos: GalleryImage[];
  try {
    photos = await listGalleryImages();
  } catch (error) {
    // At build time the NAS may be unreachable: ship an empty shell and let
    // ISR fill it. At runtime, rethrow so Next keeps serving the last good page.
    if (process.env.NEXT_PHASE !== "phase-production-build") throw error;
    console.error("Gallery unavailable at build:", error);
    photos = [];
  }
  return <PhotographyGallery photos={photos} />;
}
