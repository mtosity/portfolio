/** @type {import('next').NextConfig} */
const nextConfig = {
  transpilePackages: [
    "@mtosity/design-system",
    "@mtosity/lib",
    "@mtosity/admin",
  ],
  serverExternalPackages: ["sharp"],
  outputFileTracingExcludes: {
    "*": [
      "node_modules/sharp/**",
      "node_modules/@img/**",
    ],
  },
  images: {
    // 75 for grid tiles, 90 for the lightbox (PhotographyGallery mirrors this).
    qualities: [75, 90],
    remotePatterns: [
      {
        protocol: "https",
        hostname: "github.com",
        pathname: "/**",
      },
      {
        protocol: "https",
        hostname: "j1upd1ez6gz24psx.public.blob.vercel-storage.com",
        pathname: "/**",
      },
      // Photography gallery: originals from the Immich share (Immich Public
      // Proxy), resized here for grid tiles and the lightbox.
      {
        protocol: "https",
        hostname: "photos.mtosity.com",
        pathname: "/share/photo/**",
      },
    ],
  },
};

export default nextConfig;
