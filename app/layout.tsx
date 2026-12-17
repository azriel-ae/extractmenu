import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";
export const metadata: Metadata = { title: "Ekstraksi Menu — Dari menu menjadi data terstruktur", description: "Ekstrak, periksa, dan ekspor data menu restoran." };
export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) { return <html lang="id"><body>{children}</body></html>; }
