// TEMPORARY BLACKOUT 2026-12-10 -> 2026-12-12 (scheduled auto-revert):
// the whole site serves a generic 404. Original admin auth guard returns
// when this commit is reverted.
import { NextResponse } from "next/server";

export default function middleware() {
  return new NextResponse(null, { status: 404 });
}

export const config = {
  matcher: ["/:path*"],
};
