import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The shared packages ship TypeScript source, so Next must transpile them.
  transpilePackages: ["@nullinbox/client", "@nullinbox/ui"],
};

export default nextConfig;