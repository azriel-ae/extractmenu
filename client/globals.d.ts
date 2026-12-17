/**
 * Ambient declarations for the browser workspace scripts (compiled from
 * `client/*.ts` into `public/*.js` by `tsc -p tsconfig.client.json`).
 *
 * These scripts are global (non-module) scripts, so every declaration here is
 * global too — no import/export statements.
 */

/** Result of tax column calculations shared by the UI and the CSV builder. */
interface TaxColumnsResult {
  dpp: number | string;
  pajak: number | string;
  hargaSetelahPajak: number | string;
  non_tax: string;
}

/** A normalized menu item as produced by normalizeExtractedItems. */
interface NormalizedMenuItem {
  kategori: string;
  Nama_Produk: string;
  dpp: number | string;
}

/** Defensively parsed Gemini payload. */
interface ParsedGeminiResponse {
  is_menu_page: boolean;
  items: Record<string, unknown>[];
}

/** Public API exposed by csv-utils.js as `window.MenuUtils`. */
interface MenuUtilsApi {
  CSV_HEADERS: string[];
  cleanCategory(raw: unknown): string;
  cleanProductName(raw: unknown): string;
  parsePrice(raw: unknown): number | string;
  calculateTaxColumns(rawPrice: unknown, taxMode?: 'exclude' | 'include'): TaxColumnsResult;
  normalizeExtractedItems(
    rawItems: Record<string, unknown>[],
    fallbackCategory?: string
  ): NormalizedMenuItem[];
  groupItemsByCategory<T extends { kategori?: string }>(items: T[]): T[];
  escapeCsvField(value: unknown): string;
  buildCsv(
    items: Array<{
      kategori?: string;
      Nama_Produk?: string;
      harga?: number | string;
      dpp?: number | string;
    }>,
    options?: { taxMode?: 'exclude' | 'include'; useExcelFormulas?: boolean }
  ): string;
  parseGeminiResponseText(text: string): ParsedGeminiResponse;
}

/** Minimal pdf.js surface used by the workspace (loaded from CDN). */
interface PdfJsViewport {
  width: number;
  height: number;
}

interface PdfJsPage {
  getViewport(options: { scale: number }): PdfJsViewport;
  render(options: {
    canvasContext: CanvasRenderingContext2D;
    viewport: PdfJsViewport;
  }): { promise: Promise<void> };
  cleanup(): void;
}

interface PdfJsDocument {
  numPages: number;
  getPage(pageNumber: number): Promise<PdfJsPage>;
  destroy(): Promise<void>;
}

interface PdfJsLib {
  GlobalWorkerOptions: { workerSrc: string };
  getDocument(options: { data: Uint8Array }): { promise: Promise<PdfJsDocument> };
}

/** Minimal UTIF.js surface used by the workspace (loaded from CDN). */
interface UtifIfd {
  width: number;
  height: number;
}

interface UtifLib {
  decode(buffer: ArrayBuffer): UtifIfd[];
  decodeImage(buffer: ArrayBuffer, ifd: UtifIfd): void;
  toRGBA8(ifd: UtifIfd): Uint8Array;
}

/** heic2any converter signature (loaded from CDN). */
interface Heic2AnyFn {
  (options: { blob: Blob; toType: string; quality: number }): Promise<Blob | Blob[]>;
}

interface Window {
  MenuUtils: MenuUtilsApi;
  pdfjsLib?: PdfJsLib;
  heic2any?: Heic2AnyFn;
  UTIF?: UtifLib;
  /** Debug hook for automated browser tests; not part of the public UI. */
  __MENU_EXTRACTOR_STATE__?: unknown;
}

/** CommonJS `module` object, only defined when loaded under Node (csv-utils UMD). */
declare var module: { exports?: unknown } | undefined;
