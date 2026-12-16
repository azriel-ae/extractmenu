import { readFileSync } from "node:fs";
import { join } from "node:path";
import Script from "next/script";

export default function Home() {
  const workspace = readFileSync(join(process.cwd(), "app/workspace.html"), "utf8");
  return (
    <>
      <main dangerouslySetInnerHTML={{ __html: workspace }} />
      <Script src="/bootstrap.js" strategy="afterInteractive" />
    </>
  );
}
