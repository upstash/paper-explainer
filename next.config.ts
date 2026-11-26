import type { NextConfig } from "next";

const config: NextConfig = {
  serverExternalPackages: ["@upstash/box"],
  devIndicators: false,
};
export default config;
