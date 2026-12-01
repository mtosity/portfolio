import { abortUpload, sendChunk } from "@mtosity/admin/api/gallery-upload";

export const PUT = sendChunk;
export const DELETE = abortUpload;
export const dynamic = "force-dynamic";
