import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The shared packages ship TypeScript source, so Next must transpile them.
  transpilePackages: ["@nullinbox/client", "@nullinbox/server", "@nullinbox/ui"],
};

export default nextConfig;