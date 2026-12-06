import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Factory Traffic | Operator Console",
  description: "Live factory junction traffic and bay interlock console",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
