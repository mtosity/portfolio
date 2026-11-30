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
    ],
  },
};

export default nextConfig;
