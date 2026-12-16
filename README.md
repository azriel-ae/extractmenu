# Menu Studio

Next.js migration of the original Menu Extractor. The existing browser-side file ingestion, page queue, editing table, tax calculations, and CSV generation are retained. Gemini requests are proxied through a server route.

## Local development

1. Install Node.js 20.9+ (Node 22 recommended).
2. Copy `.env.example` to `.env.local`.
3. Set `GEMINI_API_KEY` in `.env.local`.
4. Run `npm install` then `npm run dev`.

## Vercel

Import this project, then add exactly one environment variable: `GEMINI_API_KEY`. No model selector or browser API key is required. The server includes same-origin validation and a lightweight per-instance request limit; for a high-traffic public deployment, add a durable rate-limit provider or Vercel Firewall rules.

## Model

The server uses `gemini-3.5-flash-lite` for multimodal menu extraction and JSON structured output. The model ID is fixed in the server route and is intentionally not exposed in the UI. The model uses its default minimal thinking level, suited to high-throughput structured extraction.

## Notes

- PDF pages and supported image formats are normalized in the browser before extraction.
- The API accepts normalized JPEG/PNG/WEBP page payloads only.
- Results remain in browser memory; this app does not persist uploaded menus or extracted data to a database.
- `app/workspace.html` preserves the legacy interaction markup and `public/app.js` retains the original workflow with server-side Gemini transport.
