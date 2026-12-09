import type { Metadata } from "next";

import "./globals.css";

export const metadata: Metadata = {
  title: "nullinbox",
  description: "A web and desktop email client that mints addresses on demand.",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body className="h-full">{children}</body>
    </html>
  );
}