import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = { title: "Goofy Bot", description: "A small chat app with a language model" };

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
