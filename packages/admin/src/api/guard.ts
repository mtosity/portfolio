import { createHash, timingSafeEqual } from "crypto";
import { headers } from "next/headers";
import { auth } from "../auth";

// Admin API routes accept either the owner's GitHub session (the /admin
// pages) or `Authorization: Bearer <ADMIN_API_TOKEN>` (the `mtosity` CLI in
// packages/cli). Kept out of ../auth because the middleware imports that file.

function sameSecret(a: string, b: string) {
  // Hash first so the comparison is constant-time whatever the lengths.
  const digest = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(digest(a), digest(b));
}

export async function isAdmin(): Promise<boolean> {
  const header = (await headers()).get("authorization");
  if (header?.startsWith("Bearer ")) {
    const token = process.env.ADMIN_API_TOKEN;
    // A bearer header never falls back to the session: a wrong token is a 401.
    return !!token && token.length >= 32 && sameSecret(header.slice(7).trim(), token);
  }
  return !!(await auth());
}
