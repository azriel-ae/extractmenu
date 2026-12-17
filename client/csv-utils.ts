/**
 * Pure browser/Node utilities for the menu extractor: category/product
 * cleaning, price parsing, tax column math, and the 7-column CSV builder.
 *
 * IMPORTANT: `buildCsv` output is the exported CSV contract — its headers,
 * column order, values, CRLF separators, and Excel formulas must stay
 * byte-for-byte stable. Regression coverage lives in `scripts/check-csv.mjs`.
 */

(function (root: Window, factory: () => MenuUtilsApi) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.MenuUtils = api;
  }
})(typeof window !== 'undefined' ? window : (globalThis as unknown as Window), function () {
  'use strict';

  const CSV_HEADERS: string[] = [
    'kategori',
    'Nama_Produk',
    'item_code',
    'dpp',
    'Pajak 10%',
    'Harga setelah pajak',
    'non_tax',
  ];

  /**
   * Normalize a menu category name to clean UPPERCASE without leading "Menu" or trailing colons.
   */
  function cleanCategory(raw: unknown): string {
    if (raw === null || raw === undefined) return '';
    let text = String(raw).trim().replace(/\s+/g, ' ');
    if (!text) return '';
    // Strip leading "menu " prefix (e.g., "Menu PAKET", "MENU MINUMAN")
    text = text.replace(/^menu\s+/i, '');
    // Strip trailing colons or dashes
    text = text.replace(/[:\-]+$/g, '').trim();
    text = text.replace(/\s+/g, ' ');
    return text.toUpperCase();
  }

  /**
   * Clean and normalize a product name while preserving capitalization.
   */
  function cleanProductName(raw: unknown): string {
    if (raw === null || raw === undefined) return '';
    return String(raw).trim().replace(/\s+/g, ' ');
  }

  /**
   * Parse various Indonesian/international price formats into a rounded integer, or '' if invalid.
   * Supports: 33000, "33.000", "Rp 3.500", "18k", "18.5K", "33,000", "33.000,-".
   */
  function parsePrice(raw: unknown): number | string {
    if (raw === null || raw === undefined || raw === '') return '';

    if (typeof raw === 'number') {
      return Number.isFinite(raw) && raw >= 0 ? Math.round(raw) : '';
    }

    let str = String(raw).trim();
    if (!str) return '';

    // Remove common currency prefixes and trailing Indonesian formatting suffixes like ",-" or "/-"
    str = str.replace(/(?:rp|idr)\.?\s*/gi, '');
    str = str.replace(/(?:,-|\/-)\s*$/g, '').trim();
    if (!str) return '';

    // Handle "k" / "K" shorthand (e.g., "18k", "18.5K", "18,5 k")
    const kMatch = str.match(/^(\d+(?:[.,]\d+)?)\s*k$/i);
    if (kMatch) {
      const normalized = kMatch[1].replace(',', '.');
      const val = parseFloat(normalized);
      return Number.isFinite(val) && val >= 0 ? Math.round(val * 1000) : '';
    }

    // Handle thousands with dots (e.g., "33.000", "1.250.000"), optionally followed by ",00"
    const idDecimalStripped = str.replace(/,00$/, '');
    if (/^\d{1,3}(?:\.\d{3})+$/.test(idDecimalStripped)) {
      const val = parseInt(idDecimalStripped.replace(/\./g, ''), 10);
      return Number.isFinite(val) ? val : '';
    }

    // Handle thousands with commas (e.g., "33,000", "1,250,000"), optionally followed by ".00"
    const usDecimalStripped = str.replace(/\.00$/, '');
    if (/^\d{1,3}(?:,\d{3})+$/.test(usDecimalStripped)) {
      const val = parseInt(usDecimalStripped.replace(/,/g, ''), 10);
      return Number.isFinite(val) ? val : '';
    }

    // Handle plain digits or simple decimal (e.g., "33000" or "33000.00")
    const compact = str.replace(/\s+/g, '');
    if (/^\d+(?:\.\d+)?$/.test(compact)) {
      const val = parseFloat(compact);
      return Number.isFinite(val) && val >= 0 ? Math.round(val) : '';
    }
    if (/^\d+,\d{1,2}$/.test(compact)) {
      const val = parseFloat(compact.replace(',', '.'));
      return Number.isFinite(val) && val >= 0 ? Math.round(val) : '';
    }

    return '';
  }

  /**
   * Normalize raw Gemini extracted items into canonical objects { kategori, Nama_Produk, dpp }.
   * Drops items without a valid product name and applies fallbackCategory when needed.
   */
  function normalizeExtractedItems(
    rawItems: Record<string, unknown>[],
    fallbackCategory?: string
  ): NormalizedMenuItem[] {
    if (!Array.isArray(rawItems)) return [];
    const cleanedFallback = cleanCategory(fallbackCategory);
    const result: NormalizedMenuItem[] = [];

    for (const item of rawItems) {
      if (!item || typeof item !== 'object') continue;
      const productName = cleanProductName(
        (item.Nama_Produk ?? item.nama_produk ?? item.name ?? '') as unknown
      );
      if (!productName) continue;

      const category =
        cleanCategory((item.kategori ?? item.category ?? '') as unknown) ||
        cleanedFallback ||
        'LAINNYA';

      const dpp = parsePrice((item.dpp ?? item.price ?? item.harga ?? '') as unknown);

      result.push({
        kategori: category,
        Nama_Produk: productName,
        dpp: dpp,
      });
    }

    return result;
  }

  /**
   * Group items with the same category together while preserving the order of first appearance
   * of each category and the relative order of items within each category.
   */
  function groupItemsByCategory<T extends { kategori?: string }>(items: T[]): T[] {
    if (!Array.isArray(items)) return [];
    const groups = new Map<string, T[]>();

    for (const item of items) {
      if (!item) continue;
      const key = cleanCategory(item.kategori) || 'LAINNYA';
      if (!groups.has(key)) {
        groups.set(key, []);
      }
      groups.get(key)!.push(item);
    }

    const merged: T[] = [];
    for (const groupList of groups.values()) {
      for (const item of groupList) {
        merged.push(item);
      }
    }
    return merged;
  }

  /**
   * Escape a single CSV cell following RFC 4180.
   */
  function escapeCsvField(value: unknown): string {
    if (value === null || value === undefined) return '';
    const str = String(value);
    if (/[,"\n\r]/.test(str)) {
      return '"' + str.replace(/"/g, '""') + '"';
    }
    return str;
  }

  /**
   * Calculate DPP, 10% tax, and after-tax price for either 'exclude' or 'include' mode.
   * non_tax is always left empty.
   */
  function calculateTaxColumns(
    rawPrice: unknown,
    taxMode?: 'exclude' | 'include'
  ): TaxColumnsResult {
    const mode = taxMode === 'include' ? 'include' : 'exclude';
    const price = parsePrice(rawPrice);
    if (price === '') {
      return {
        dpp: '',
        pajak: '',
        hargaSetelahPajak: '',
        non_tax: '',
      };
    }

    // parsePrice returned a non-empty value, so from here on it is a rounded integer.
    if (mode === 'include') {
      const hargaSetelahPajak = price as number;
      const pajak = Math.round(hargaSetelahPajak / 11);
      const dpp = hargaSetelahPajak - pajak;
      return {
        dpp,
        pajak,
        hargaSetelahPajak,
        non_tax: '',
      };
    }

    const dpp = price as number;
    const pajak = Math.round(dpp * 0.1);
    const hargaSetelahPajak = dpp + pajak;
    return {
      dpp,
      pajak,
      hargaSetelahPajak,
      non_tax: '',
    };
  }

  /**
   * Build the 7-column CSV string matching the target template with sequential item_code (1..N)
   * and computed (or Excel formula) tax columns, separated by CRLF without a trailing newline.
   */
  function buildCsv(
    items: Array<{
      kategori?: string;
      Nama_Produk?: string;
      harga?: number | string;
      dpp?: number | string;
    }>,
    options?: { taxMode?: 'exclude' | 'include'; useExcelFormulas?: boolean }
  ): string {
    const opts = options || {};
    const taxMode = opts.taxMode === 'include' ? 'include' : 'exclude';
    const useExcelFormulas = Boolean(opts.useExcelFormulas);
    const lines: string[] = [CSV_HEADERS.map(escapeCsvField).join(',')];

    const toCellStr = (v: number | string | null | undefined): string =>
      v === 0 || (v !== '' && v !== null && v !== undefined) ? String(v) : '';

    if (Array.isArray(items)) {
      let itemIndex = 0;
      for (const item of items) {
        if (!item) continue;
        itemIndex += 1;
        const itemCode = String(itemIndex);
        const rowNum = itemIndex + 1; // Row 1 is CSV header, first data item is row 2
        const rawPrice = item.harga !== undefined ? item.harga : item.dpp;

        let dppVal = '';
        let pajakVal = '';
        let afterTaxVal = '';

        if (useExcelFormulas) {
          const parsed = parsePrice(rawPrice);
          if (parsed !== '') {
            if (taxMode === 'include') {
              dppVal = '=F' + rowNum + '-E' + rowNum;
              pajakVal = '=F' + rowNum + '/11';
              afterTaxVal = String(parsed);
            } else {
              dppVal = String(parsed);
              pajakVal = '=D' + rowNum + '*0.1';
              afterTaxVal = '=D' + rowNum + '+E' + rowNum;
            }
          }
        } else {
          const calc = calculateTaxColumns(rawPrice, taxMode);
          dppVal = toCellStr(calc.dpp);
          pajakVal = toCellStr(calc.pajak);
          afterTaxVal = toCellStr(calc.hargaSetelahPajak);
        }

        const row = [
          item.kategori ?? '',
          item.Nama_Produk ?? '',
          itemCode,
          dppVal,
          pajakVal,
          afterTaxVal,
          '', // non_tax left empty
        ];
        lines.push(row.map(escapeCsvField).join(','));
      }
    }

    return lines.join('\r\n');
  }

  /**
   * Defensively parse Gemini response text (stripping optional markdown code fences or prose wrappers).
   */
  function parseGeminiResponseText(text: string): ParsedGeminiResponse {
    if (typeof text !== 'string' || !text.trim()) {
      throw new Error('Respons teks dari Gemini kosong.');
    }

    let cleaned = text.trim();

    // Strip markdown code fences like ```json ... ``` or ``` ... ```
    const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
    if (fenceMatch && fenceMatch[1]) {
      cleaned = fenceMatch[1].trim();
    }

    let parsed: any;
    try {
      parsed = JSON.parse(cleaned);
    } catch (_err) {
      // Fallback: find outermost JSON object or array
      const firstObj = cleaned.indexOf('{');
      const lastObj = cleaned.lastIndexOf('}');
      const firstArr = cleaned.indexOf('[');
      const lastArr = cleaned.lastIndexOf(']');

      let candidate: string | null = null;
      if (
        firstObj !== -1 &&
        lastObj > firstObj &&
        (firstArr === -1 || firstObj < firstArr)
      ) {
        candidate = cleaned.slice(firstObj, lastObj + 1);
      } else if (firstArr !== -1 && lastArr > firstArr) {
        candidate = cleaned.slice(firstArr, lastArr + 1);
      }

      if (!candidate) {
        throw new Error('Format JSON dari respons Gemini tidak dapat dibaca.');
      }

      try {
        parsed = JSON.parse(candidate);
      } catch (innerErr) {
        throw new Error('Gagal mem-parsing JSON dari Gemini: ' + (innerErr as Error).message);
      }
    }

    if (Array.isArray(parsed)) {
      return {
        is_menu_page: parsed.length > 0,
        items: parsed,
      };
    }

    if (parsed && typeof parsed === 'object') {
      const items = Array.isArray(parsed.items) ? parsed.items : [];
      const isMenuPage =
        typeof parsed.is_menu_page === 'boolean'
          ? parsed.is_menu_page
          : items.length > 0;
      return {
        is_menu_page: isMenuPage,
        items: items,
      };
    }

    throw new Error('Struktur JSON respons Gemini tidak sesuai ekspektasi.');
  }

  return {
    CSV_HEADERS,
    cleanCategory,
    cleanProductName,
    parsePrice,
    calculateTaxColumns,
    normalizeExtractedItems,
    groupItemsByCategory,
    escapeCsvField,
    buildCsv,
    parseGeminiResponseText,
  };
});
