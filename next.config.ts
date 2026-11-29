import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  /* config options here */
  typescript: {
    ignoreBuildErrors: true,
  },
  reactStrictMode: false,
};

export default nextConfig;

// Cerebro IA: config local (sin cambios funcionales)

// Cerebro IA: hot-reload de mini-servicios
