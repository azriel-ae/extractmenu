# Migration notes

## Preserved from the source
- Multi-file upload, drag/drop, clipboard image paste.
- PDF.js page splitting, HEIC conversion, TIFF decoding, image normalization.
- Per-page selection, retry, cancellation, and sequential processing.
- Category context passed between sequential pages.
- Editable category/product/price rows, manual rows, source lightbox.
- Include/exclude 10% tax calculations and Excel formulas.
- CSV preview, clipboard copy, and download with the original seven-column schema.

## Security changes
- Removed API key and model controls from the UI.
- Removed API key/model localStorage persistence and direct browser-to-Google requests.
- Added `/api/extract`, which reads `GEMINI_API_KEY` only on the server.
- Fixed model to `gemini-3.5-flash-lite`; model selection remains server-side only.
- Added request validation and sanitized API errors.

## Follow-up hardening
- Consider adding per-IP rate limiting and a request-size policy at the edge.
- Evaluate Vercel request body and execution limits with large multi-page menus.
- Replace CDN decoders with pinned npm packages if offline/reproducible builds are required.
