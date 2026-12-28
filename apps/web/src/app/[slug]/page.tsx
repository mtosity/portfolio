import { notFound, redirect } from "next/navigation";
import { listPublishedNotes, slugify } from "@mtosity/lib/notes";

// Notes live in Postgres (same source as /api/notes and the admin editor), so
// a clean URL must resolve against the database, not the retired Leaflet feed.
// Dynamic so a note published or renamed just now resolves immediately.
export const dynamic = "force-dynamic";

export default async function NoteRedirect({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;

  let notes;
  try {
    notes = await listPublishedNotes();
  } catch {
    notFound();
  }

  // Same matching rules as the ?note= deep link on /notes.
  const match = notes!.find(
    (n) => n.slug === slug || slugify(n.title) === slug || n.id === slug
  );

  if (!match) notFound();

  redirect(`/notes?note=${match.slug}`);
}
