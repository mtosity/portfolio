# mtosity CLI

Create notes and upload images to mtosity.com from the terminal.

```sh
mtosity notes create --title "Hello" note.md     # publish a Markdown note
mtosity notes create --title "WIP" --draft -     # body from stdin, as a draft
mtosity notes edit hello note.md                 # replace the body (by slug or id)
mtosity notes edit hello --title "Hello again"   # other fields stay as they are
mtosity notes publish|unpublish|show|delete <slug>
mtosity notes list [--drafts] [--json]

mtosity images upload a.jpg b.png                # note images → URL + Markdown
mtosity photos upload DSC0001.jpg …              # /photography gallery
```

Local images in a Markdown body (`![alt](./photo.jpg)`, relative to the file)
are uploaded first and their links rewritten, so a note with pictures is one
command.

## How it works

- Every command calls the site's admin API (`/api/admin/*`) with
  `Authorization: Bearer <ADMIN_API_TOKEN>`. The routes accept that token or
  the owner's GitHub session (`packages/admin/src/api/guard.ts`).
- Images are uploaded **byte-for-byte** in 4 MB chunks through
  `/api/admin/gallery/upload?album=gallery|notes`, which relays them to Immich
  (photos.mtosity.com). Nothing is resized or re-encoded on the way in.
  - `photos` → the "Portfolio" album, shown on /photography.
  - `images` and note bodies → the "Notes" album. The URL put in the note is
    the original wrapped in the site's image optimizer (1920 px, q90).
- Markdown is converted to HTML with `marked` (GFM). A note made this way has
  no Tiptap JSON; the /admin editor loads its HTML instead.

## Setup

```sh
pnpm install                                   # from the repo root
ln -s "$PWD/packages/cli/bin/mtosity.mjs" ~/.local/bin/mtosity
pbpaste | mtosity login                        # token = ADMIN_API_TOKEN on Vercel
```

The token is saved to `~/.config/mtosity/config.json` (mode 600).
`MTOSITY_TOKEN` and `MTOSITY_URL` override it.
