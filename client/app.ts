/**
 * Workspace UI controller: file/page ingestion (images, PDF, HEIC, TIFF),
 * Gemini extraction calls with retry, editable results table, CSV preview,
 * and CSV copy/download. CSV strings are always produced by
 * `window.MenuUtils.buildCsv` — do not alter that contract.
 */
(function () {
  'use strict';

  const Utils = window.MenuUtils;
  if (!Utils) {
    throw new Error('MenuUtils (csv-utils.js) not found.');
  }

  if (window.pdfjsLib?.GlobalWorkerOptions) {
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
  }

  type TaxMode = 'exclude' | 'include';
  type TabName = 'table' | 'csv';
  type PageStatus = 'pending' | 'processing' | 'done' | 'skip' | 'error';

  interface PageItem {
    id: string;
    fileName: string;
    sourceLabel: string;
    baseName: string;
    mimeType: string;
    base64: string;
    previewUrl: string;
    checked: boolean;
    status: PageStatus;
    statusText: string;
    itemCount: number;
    errorMsg: string;
  }

  interface RowItem {
    id: string;
    pageId: string | null;
    sourceLabel: string;
    kategori: string;
    Nama_Produk: string;
    harga: number | string;
    dpp: number | string;
  }

  interface NormalizedJpegData {
    mimeType: string;
    base64: string;
    previewUrl: string;
  }

  interface ApiError extends Error {
    httpStatus?: number;
    fatal?: boolean;
  }

  const STORAGE_KEYS = { TAX_MODE: 'menu_extractor_tax_mode' };
  const REQUEST_TIMEOUT_MS = 60000;

  const MAX_IMAGE_DIM = 2048;
  const PDF_TARGET_MAX_DIM = 2200;
  const PDF_FALLBACK_MAX_BYTES = 15 * 1024 * 1024;
  const RETRY_DELAYS_MS: number[] = [3000, 6000, 12000];

  const STANDARD_IMAGE_EXTS = new Set<string>([
    'jpg',
    'jpeg',
    'png',
    'webp',
    'gif',
    'bmp',
    'avif',
    'svg',
    'ico',
  ]);

  const state = {
    pages: [] as PageItem[], // { id, fileName, sourceLabel, baseName, mimeType, base64, previewUrl, checked, status, statusText, itemCount, errorMsg }
    rows: [] as RowItem[], // { id, pageId, sourceLabel, kategori, Nama_Produk, harga, dpp }
    isExtracting: false,
    abortController: null as AbortController | null,
    activeTab: 'table' as TabName, // 'table' | 'csv'
    taxMode: 'exclude' as TaxMode, // 'exclude' | 'include'
    useExcelFormulas: false,
    clipboardCounter: 0,
    nextId: 1,
  };

  // DOM Elements
  const el = {
    alertBanner: document.getElementById('alertBanner')!,
    alertMessage: document.getElementById('alertMessage')!,
    closeAlertBtn: document.getElementById('closeAlertBtn')!,

    dropzone: document.getElementById('dropzone')!,
    fileInput: document.getElementById('fileInput')! as HTMLInputElement,

    queueSection: document.getElementById('queueSection')!,
    queueSummary: document.getElementById('queueSummary')!,
    addMoreBtn: document.getElementById('addMoreBtn')! as HTMLButtonElement,
    clearQueueBtn: document.getElementById('clearQueueBtn')! as HTMLButtonElement,
    cancelBtn: document.getElementById('cancelBtn')! as HTMLButtonElement,
    extractBtn: document.getElementById('extractBtn')! as HTMLButtonElement,

    progressWrap: document.getElementById('progressWrap')!,
    progressText: document.getElementById('progressText')!,
    progressPercent: document.getElementById('progressPercent')!,
    progressBar: document.getElementById('progressBar')!,
    pageGrid: document.getElementById('pageGrid')!,

    resultsSection: document.getElementById('resultsSection')!,
    resultsSummary: document.getElementById('resultsSummary')!,
    taxModeButtons: Array.from(document.querySelectorAll<HTMLButtonElement>('[data-tax-mode]')),
    groupCategoryCheckbox: document.getElementById('groupCategoryCheckbox')! as HTMLInputElement,
    excelFormulaCheckbox: document.getElementById('excelFormulaCheckbox')! as HTMLInputElement,
    thDpp: document.getElementById('thDpp')!,
    thAfterTax: document.getElementById('thAfterTax')!,
    addRowBtn: document.getElementById('addRowBtn')! as HTMLButtonElement,
    tabTableBtn: document.getElementById('tabTableBtn')! as HTMLButtonElement,
    tabCsvBtn: document.getElementById('tabCsvBtn')! as HTMLButtonElement,
    copyCsvBtn: document.getElementById('copyCsvBtn')! as HTMLButtonElement,
    downloadCsvBtn: document.getElementById('downloadCsvBtn')! as HTMLButtonElement,
    tablePanel: document.getElementById('tablePanel')!,
    csvPanel: document.getElementById('csvPanel')!,
    resultTbody: document.getElementById('resultTbody')!,
    csvPreview: document.getElementById('csvPreview')!,

    lightboxModal: document.getElementById('lightboxModal')!,
    lightboxBackdrop: document.getElementById('lightboxBackdrop')!,
    lightboxCloseBtn: document.getElementById('lightboxCloseBtn')!,
    lightboxTitle: document.getElementById('lightboxTitle')!,
    lightboxImg: document.getElementById('lightboxImg')! as HTMLImageElement,
  };

  function genId(prefix: string): string {
    return prefix + '_' + state.nextId++;
  }

  function showAlert(message: string, type?: 'error' | 'warn' | 'success'): void {
    el.alertMessage.textContent = message;
    el.alertBanner.className = 'alert-banner';
    if (type === 'error') el.alertBanner.classList.add('is-error');
    else if (type === 'warn') el.alertBanner.classList.add('is-warn');
    else if (type === 'success') el.alertBanner.classList.add('is-success');
    el.alertBanner.classList.remove('hidden');
  }

  function hideAlert(): void {
    el.alertBanner.classList.add('hidden');
  }

  function getFileExtension(name: unknown): string {
    if (!name || typeof name !== 'string') return '';
    const dot = name.lastIndexOf('.');
    return dot !== -1 ? name.slice(dot + 1).toLowerCase() : '';
  }

  function stripExtension(name: unknown): string {
    if (!name || typeof name !== 'string') return 'menu';
    const dot = name.lastIndexOf('.');
    return dot > 0 ? name.slice(0, dot) : name;
  }

  function initSettings(): void {
    try {
      const savedTaxMode: TaxMode = localStorage.getItem(STORAGE_KEYS.TAX_MODE) === 'include' ? 'include' : 'exclude';
      state.taxMode = savedTaxMode;
    } catch (_err) { state.taxMode = 'exclude'; }
    updateTaxModeUI();
  }

  // --- Image & Document Ingestion ---

  function blobToDataUrl(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = () => reject(new Error('Failed to read file data.'));
      reader.readAsDataURL(blob);
    });
  }

  function canvasToJpegData(canvas: HTMLCanvasElement, quality: number): NormalizedJpegData {
    const dataUrl = canvas.toDataURL('image/jpeg', quality);
    const commaIdx = dataUrl.indexOf(',');
    const base64 = commaIdx !== -1 ? dataUrl.slice(commaIdx + 1) : '';
    return {
      mimeType: 'image/jpeg',
      base64,
      previewUrl: dataUrl,
    };
  }

  function renderSourceToNormalizedJpeg(
    source: CanvasImageSource,
    width: number,
    height: number,
    maxDim: number,
    quality: number
  ): NormalizedJpegData {
    const safeW = Math.max(1, width || 1200);
    const safeH = Math.max(1, height || 1200);
    const ratio = Math.min(1, maxDim / Math.max(safeW, safeH));
    const targetW = Math.max(1, Math.round(safeW * ratio));
    const targetH = Math.max(1, Math.round(safeH * ratio));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, targetW, targetH);
    ctx.drawImage(source, 0, 0, targetW, targetH);
    return canvasToJpegData(canvas, quality);
  }

  async function loadImageElementFromBlob(blob: Blob): Promise<HTMLImageElement> {
    const url = URL.createObjectURL(blob);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error('Failed to decode image.'));
        image.src = url;
      });
      return img;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  async function normalizeStandardImageBlob(blob: Blob, fileName: string): Promise<NormalizedJpegData> {
    const ext = getFileExtension(fileName);
    let workingBlob = blob;

    // Ensure SVG blobs missing MIME type get image/svg+xml so browsers decode them properly
    if (ext === 'svg' && (!blob.type || blob.type === 'application/octet-stream')) {
      workingBlob = new Blob([await blob.arrayBuffer()], { type: 'image/svg+xml' });
    }

    try {
      const img = await loadImageElementFromBlob(workingBlob);
      const w = img.naturalWidth || img.width || 1200;
      const h = img.naturalHeight || img.height || 1200;
      return renderSourceToNormalizedJpeg(img, w, h, MAX_IMAGE_DIM, 0.92);
    } catch (imgErr) {
      if (typeof createImageBitmap === 'function') {
        const bitmap = await createImageBitmap(workingBlob);
        try {
          return renderSourceToNormalizedJpeg(
            bitmap,
            bitmap.width,
            bitmap.height,
            MAX_IMAGE_DIM,
            0.92
          );
        } finally {
          if (typeof bitmap.close === 'function') bitmap.close();
        }
      }
      throw imgErr;
    }
  }

  async function ingestPdfFile(file: File): Promise<PageItem[]> {
    const baseName = stripExtension(file.name);

    if (window.pdfjsLib) {
      // When pdf.worker.min.js is loaded as a classic <script>, PDF.js sets globalThis.pdfjsWorker
      // and runs in-thread without fetching a remote worker (which would fail CORS under file://).
      const buf = await file.arrayBuffer();
      const loadingTask = window.pdfjsLib.getDocument({ data: new Uint8Array(buf) });
      const pdfDoc = await loadingTask.promise;
      const total = pdfDoc.numPages;
      const pages: PageItem[] = [];

      for (let pageNum = 1; pageNum <= total; pageNum++) {
        const page = await pdfDoc.getPage(pageNum);
        const vp1 = page.getViewport({ scale: 1 });
        const scale = Math.min(
          2.0,
          PDF_TARGET_MAX_DIM / Math.max(vp1.width, vp1.height, 1)
        );
        const viewport = page.getViewport({ scale });

        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(viewport.width));
        canvas.height = Math.max(1, Math.round(viewport.height));
        const ctx = canvas.getContext('2d')!;
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        await page.render({ canvasContext: ctx, viewport }).promise;
        const jpeg = canvasToJpegData(canvas, 0.90);

        pages.push({
          id: genId('page'),
          fileName: `${file.name} (p.${pageNum}/${total})`,
          sourceLabel: `${baseName} · p${pageNum}`,
          baseName,
          mimeType: jpeg.mimeType,
          base64: jpeg.base64,
          previewUrl: jpeg.previewUrl,
          checked: true,
          status: 'pending',
          statusText: 'Ready',
          itemCount: 0,
          errorMsg: '',
        });

        page.cleanup();
      }

      if (typeof pdfDoc.destroy === 'function') {
        await pdfDoc.destroy();
      }
      return pages;
    }

    // Fallback when pdf.js is unavailable (e.g., offline without CDN)
    if (file.size > PDF_FALLBACK_MAX_BYTES) {
      throw new Error(
        `PDF "${file.name}" exceeds 15 MB and pdf.js is unavailable to split it into pages.`
      );
    }

    const dataUrl = await blobToDataUrl(file);
    const commaIdx = dataUrl.indexOf(',');
    const base64 = commaIdx !== -1 ? dataUrl.slice(commaIdx + 1) : '';

    return [
      {
        id: genId('page'),
        fileName: `${file.name} (direct PDF)`,
        sourceLabel: baseName,
        baseName,
        mimeType: 'application/pdf',
        base64,
        previewUrl: '',
        checked: true,
        status: 'pending',
        statusText: 'Ready (PDF)',
        itemCount: 0,
        errorMsg: '',
      },
    ];
  }

  async function ingestHeicFile(file: File): Promise<PageItem[]> {
    if (typeof window.heic2any !== 'function') {
      throw new Error(
        `HEIC converter library is unavailable for reading "${file.name}".`
      );
    }

    const converted = await window.heic2any({
      blob: file,
      toType: 'image/jpeg',
      quality: 0.92,
    });

    const blobs = Array.isArray(converted) ? converted : [converted];
    const baseName = stripExtension(file.name);
    const pages: PageItem[] = [];

    for (let i = 0; i < blobs.length; i++) {
      const normalized = await normalizeStandardImageBlob(blobs[i], 'converted.jpg');
      const suffix = blobs.length > 1 ? ` (${i + 1}/${blobs.length})` : '';
      pages.push({
        id: genId('page'),
        fileName: file.name + suffix,
        sourceLabel: blobs.length > 1 ? `${baseName} · ${i + 1}` : baseName,
        baseName,
        mimeType: normalized.mimeType,
        base64: normalized.base64,
        previewUrl: normalized.previewUrl,
        checked: true,
        status: 'pending',
        statusText: 'Ready',
        itemCount: 0,
        errorMsg: '',
      });
    }

    return pages;
  }

  async function ingestTiffFile(file: File): Promise<PageItem[]> {
    if (!window.UTIF) {
      throw new Error(
        `TIFF decoder library is unavailable for reading "${file.name}".`
      );
    }

    const buf = await file.arrayBuffer();
    const ifds = window.UTIF.decode(buf);
    if (!ifds || ifds.length === 0) {
      throw new Error(`TIFF file "${file.name}" is empty or corrupt.`);
    }

    const baseName = stripExtension(file.name);
    const pages: PageItem[] = [];

    for (let i = 0; i < ifds.length; i++) {
      const ifd = ifds[i];
      window.UTIF.decodeImage(buf, ifd);
      const rgba = window.UTIF.toRGBA8(ifd);
      const w = ifd.width;
      const h = ifd.height;
      if (!w || !h) continue;

      const tempCanvas = document.createElement('canvas');
      tempCanvas.width = w;
      tempCanvas.height = h;
      const tempCtx = tempCanvas.getContext('2d')!;
      const imgData = new ImageData(new Uint8ClampedArray(rgba), w, h);
      tempCtx.putImageData(imgData, 0, 0);

      const jpeg = renderSourceToNormalizedJpeg(tempCanvas, w, h, MAX_IMAGE_DIM, 0.92);
      const suffix = ifds.length > 1 ? ` (p.${i + 1}/${ifds.length})` : '';

      pages.push({
        id: genId('page'),
        fileName: file.name + suffix,
        sourceLabel: ifds.length > 1 ? `${baseName} · p${i + 1}` : baseName,
        baseName,
        mimeType: jpeg.mimeType,
        base64: jpeg.base64,
        previewUrl: jpeg.previewUrl,
        checked: true,
        status: 'pending',
        statusText: 'Ready',
        itemCount: 0,
        errorMsg: '',
      });
    }

    if (pages.length === 0) {
      throw new Error(`No valid image pages found in "${file.name}".`);
    }

    return pages;
  }

  async function ingestFile(file: File): Promise<PageItem[]> {
    const ext = getFileExtension(file.name);
    const mime = (file.type || '').toLowerCase();

    if (mime === 'application/pdf' || ext === 'pdf') {
      return ingestPdfFile(file);
    }

    if (
      mime === 'image/heic' ||
      mime === 'image/heif' ||
      ext === 'heic' ||
      ext === 'heif'
    ) {
      return ingestHeicFile(file);
    }

    if (mime === 'image/tiff' || ext === 'tif' || ext === 'tiff') {
      return ingestTiffFile(file);
    }

    if (mime.startsWith('image/') || STANDARD_IMAGE_EXTS.has(ext)) {
      const normalized = await normalizeStandardImageBlob(file, file.name);
      const baseName = stripExtension(file.name);
      return [
        {
          id: genId('page'),
          fileName: file.name,
          sourceLabel: baseName,
          baseName,
          mimeType: normalized.mimeType,
          base64: normalized.base64,
          previewUrl: normalized.previewUrl,
          checked: true,
          status: 'pending',
          statusText: 'Ready',
          itemCount: 0,
          errorMsg: '',
        },
      ];
    }

    throw new Error(`Unsupported file format: "${file.name}".`);
  }

  async function handleIncomingFiles(fileList: FileList | File[]): Promise<void> {
    const files = Array.from(fileList || []);
    if (files.length === 0) return;

    hideAlert();
    const errors: string[] = [];
    let addedCount = 0;

    // Temporary feedback during heavy PDF/HEIC decoding
    el.queueSection.classList.remove('hidden');
    el.queueSummary.textContent = 'Preparing files...';

    for (const file of files) {
      try {
        const newPages = await ingestFile(file);
        state.pages.push(...newPages);
        addedCount += newPages.length;
      } catch (err) {
        errors.push((err as Error).message || `Failed to process ${file.name}`);
      }
    }

    renderQueue();

    if (errors.length > 0) {
      showAlert(errors.join(' | '), addedCount > 0 ? 'warn' : 'error');
    }
  }

  // --- Gemini API Call ---

  function buildExtractionPrompt(lastCategory: string): string {
    const lines = [
      'Anda adalah sistem ekstraksi data menu restoran yang sangat presisi.',
      'Ekstrak seluruh daftar menu beserta harga dari gambar (atau dokumen) ini ke dalam JSON terstruktur sesuai schema.',
      '',
      'ATURAN KETAT:',
      '1. Tata letak gambar bisa sangat tidak konsisten: zig-zag, kolase foto, grid kartu, tabel, daftar menyamping berpemisah "|", atau harga terletak di kiri/atas/bawah nama produk. Cocokkan setiap nama produk dengan harga yang benar berdasarkan kedekatan posisi visual.',
      '2. Jika gambar/halaman BUKAN daftar menu (misal halaman sampul/cover, halaman doa, atau hanya info alamat/kontak tanpa item menu & harga), kembalikan is_menu_page: false dan items: [].',
      '3. Kolom "kategori":',
      '   - Gunakan HURUF KAPITAL semua dan hapus kata awalan "Menu" serta tanda baca ":" di akhir (contoh: "Menu PAKET" -> "PAKET", "Menu BARU" -> "BARU", "Nasi Kotak" -> "NASI KOTAK", "TAMBAHAN ISIAN NASI KOTAK:" -> "TAMBAHAN ISIAN NASI KOTAK").',
      '   - Satu halaman bisa memiliki lebih dari 1 kategori; pisahkan item sesuai kategorinya masing-masing.',
      lastCategory
        ? `   - Jika halaman ini adalah lanjutan menu tanpa judul kategori di halaman, gunakan kategori sebelumnya: "${lastCategory}".`
        : '   - Jika tidak tertulis judul kategori sama sekali pada halaman ini, gunakan kategori yang paling sesuai atau "LAINNYA".',
      '4. Kolom "Nama_Produk":',
      '   - Gunakan Title Case yang rapi dan konsisten.',
      '   - Gabungkan keterangan cara masak/penyajian/suhu menjadi satu nama produk (contoh: "Lele Goreng/Bakar", "Teh Manis Panas/Dingin", "Paket Nila Goreng/Bakar", "Gurami Bakar/Goreng").',
      '   - Pecah sub-varian yang punya harga berbeda menjadi baris terpisah diawali nama induknya (contoh: "Cap Cay" dengan "- Biasa 30.000" & "- Seafood 36.000" -> "Cap Cay Biasa" dan "Cap Cay Seafood"; "Nasi Goreng" dengan "28.000 Biasa -" & "36.000 Seafood -" -> "Nasi Goreng Biasa" dan "Nasi Goreng Seafood"; "Tempe/Tahu" dengan "- Penyet 20.000" & "- Goreng 14.000" -> "Tempe/Tahu Penyet" dan "Tempe/Tahu Goreng").',
      '   - Pecah daftar inline di bawah judul kelompok menjadi baris terpisah diawali nama kelompoknya (contoh: judul "Juice" dengan "Alpukat 16.000 | Mangga 15.000" -> "Juice Alpukat" 16000, "Juice Mangga" 15000).',
      '   - Jika ada beberapa varian rasa dengan SATU harga yang sama, gabungkan dalam tanda kurung dengan pemisah " / " (contoh: "Lidah Buaya (Cocopandan / Lemon)", "Milkshake (Orange / Strawberry / Melon / Rose)").',
      '   - Abaikan daftar rincian isi paket/bullet ingredients (contoh: "• NASI • AYAM KAMPUNG • BIHUN • TAHU • SAMBAL" pada kartu Nasi Kotak BUKAN produk terpisah).',
      '   - Perbaiki kata yang terpotong gambar atau salah ketik ringan berdasarkan konteks menu Indonesia (contoh: "Es Daw" tertutup gelas -> "Es Dawet", "Orang" pada milkshake -> "Orange").',
      '   - Abaikan nomor telepon, alamat, akun media sosial, serta catatan PPN.',
      '5. Kolom "dpp":',
      '   - Isi dengan bilangan bulat murni harga dalam Rupiah PERSIS seperti angka yang tertera pada menu (tanpa titik, koma, atau "Rp", misal 33.000 -> 33000, 3.500 -> 3500).',
      '   - Jangan menghitung atau menambahkan pajak PPN 10% pada nilai dpp.',
    ];

    return lines.join('\n');
  }

  function delayWithAbort(ms: number, signal: AbortSignal | null): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal && signal.aborted) {
        reject(new DOMException('Cancelled', 'AbortError'));
        return;
      }
      const timer = setTimeout(() => {
        if (signal) signal.removeEventListener('abort', onAbort);
        resolve();
      }, ms);

      function onAbort(): void {
        clearTimeout(timer);
        reject(new DOMException('Cancelled', 'AbortError'));
      }

      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }
    });
  }

  function buildApiError(status: number, apiMsg: string): ApiError {
    const messages: Record<number, string> = {
      400: 'The document format or request could not be processed.',
      500: 'The AI service configuration is unavailable or a server error occurred.',
      401: 'The server AI access configuration is not valid.',
      403: 'AI service access was denied. Check the server configuration.',
      413: 'The page is too large to process. Try uploading a lower-resolution file.',
      429: 'The AI usage limit was reached. Please try again in a moment.',
      503: 'The AI service is busy. Please try again in a moment.',
    };
    const err = new Error(messages[status] || apiMsg || `Request failed (HTTP ${status}).`) as ApiError;
    err.httpStatus = status;
    err.fatal = [400, 401, 403, 404, 500].includes(status);
    return err;
  }

  async function getRequestImage(page: PageItem): Promise<{ mimeType: string; data: string }> {
    if (page.base64.length <= 5_500_000) return { mimeType: page.mimeType, data: page.base64 };
    const image = new Image();
    image.src = `data:${page.mimeType};base64,${page.base64}`;
    await new Promise((resolve, reject) => { image.onload = resolve; image.onerror = reject; });
    let scale = Math.min(1, 1600 / Math.max(image.naturalWidth, image.naturalHeight));
    for (let attempt = 0; attempt < 5; attempt++) {
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Could not prepare the image for upload.');
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const encoded = canvas.toDataURL('image/jpeg', 0.78 - attempt * 0.07).split(',')[1];
      if (encoded.length <= 5_500_000) return { mimeType: 'image/jpeg', data: encoded };
      scale *= 0.78;
    }
    throw new Error('The page is still too large after compression.');
  }

  async function callGeminiForPage(
    page: PageItem,
    lastCategory: string,
    signal: AbortSignal | null,
    onRetryWait?: (sec: number, code: number | string) => void
  ): Promise<{ isMenuPage: boolean; items: NormalizedMenuItem[] }> {
    const requestImage = await getRequestImage(page);
    const payload = { ...requestImage, lastCategory: lastCategory || '' };
    for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
      if (signal && signal.aborted) throw new DOMException('Cancelled', 'AbortError');
      const reqController = new AbortController();
      let timedOut = false;
      const onUserAbort = () => reqController.abort();
      if (signal) signal.addEventListener('abort', onUserAbort, { once: true });
      const timeoutId = setTimeout(() => { timedOut = true; reqController.abort(); }, REQUEST_TIMEOUT_MS);
      let resp: Response;
      let data: any = null;
      try {
        resp = await fetch('/api/extract', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal: reqController.signal,
        });
        if ((resp.status === 429 || resp.status === 503) && attempt < RETRY_DELAYS_MS.length) {
          clearTimeout(timeoutId);
          if (signal) signal.removeEventListener('abort', onUserAbort);
          const waitMs = RETRY_DELAYS_MS[attempt];
          if (onRetryWait) onRetryWait(Math.round(waitMs / 1000), resp.status);
          await delayWithAbort(waitMs, signal);
          continue;
        }
        data = await resp.json().catch(() => null);
      } catch (fetchErr) {
        if (signal && signal.aborted) throw new DOMException('Cancelled', 'AbortError');
        if (timedOut) {
          if (attempt < RETRY_DELAYS_MS.length) {
            clearTimeout(timeoutId);
            if (signal) signal.removeEventListener('abort', onUserAbort);
            const waitMs = RETRY_DELAYS_MS[attempt];
            if (onRetryWait) onRetryWait(Math.round(waitMs / 1000), 'Timeout');
            await delayWithAbort(waitMs, signal);
            continue;
          }
          throw new Error('The request timed out. Please retry this page.');
        }
        throw fetchErr;
      } finally {
        clearTimeout(timeoutId);
        if (signal) signal.removeEventListener('abort', onUserAbort);
      }
      if (!resp.ok) throw buildApiError(resp.status, data?.error || data?.message);
      const parsed = data?.result;
      if (!parsed || typeof parsed !== 'object') throw new Error('The extraction response has an unexpected format.');
      if (!parsed.is_menu_page || !Array.isArray(parsed.items) || parsed.items.length === 0) return { isMenuPage: false, items: [] };
      const normalized = Utils.normalizeExtractedItems(parsed.items, lastCategory);
      return { isMenuPage: normalized.length > 0, items: normalized };
    }
    throw new Error('Retry limit exceeded.');
  }

  function replaceRowsForPage(page: PageItem, newItems: NormalizedMenuItem[]): void {
    const mappedNewRows: RowItem[] = newItems.map((item) => ({
      id: genId('row'),
      pageId: page.id,
      sourceLabel: page.sourceLabel,
      kategori: item.kategori,
      Nama_Produk: item.Nama_Produk,
      harga: item.dpp,
      dpp: item.dpp,
    }));

    const firstExistingIdx = state.rows.findIndex((r) => r.pageId === page.id);
    if (firstExistingIdx === -1) {
      state.rows.push(...mappedNewRows);
      return;
    }

    const filtered: RowItem[] = [];
    let inserted = false;
    for (let i = 0; i < state.rows.length; i++) {
      if (state.rows[i].pageId === page.id) {
        if (!inserted) {
          filtered.push(...mappedNewRows);
          inserted = true;
        }
      } else {
        filtered.push(state.rows[i]);
      }
    }
    state.rows = filtered;
  }

  function findPreviousCategoryBeforePage(targetPageIndex: number): string {
    for (let i = targetPageIndex - 1; i >= 0; i--) {
      const prevPageId = state.pages[i].id;
      for (let j = state.rows.length - 1; j >= 0; j--) {
        if (state.rows[j].pageId === prevPageId && state.rows[j].kategori) {
          return state.rows[j].kategori;
        }
      }
    }
    return '';
  }

  async function processSinglePage(
    page: PageItem,
    pageIndex: number,
    signal: AbortSignal,
    lastCategoryRef: { value: string }
  ): Promise<void> {
    page.status = 'processing';
    page.statusText = 'Processing...';
    page.errorMsg = '';
    renderQueue();

    try {
      const result = await callGeminiForPage(
        page,
        lastCategoryRef.value,
        signal,
        (sec, code) => {
          page.statusText = `Limit (${code}), waiting ${sec}s...`;
          renderQueue();
        }
      );

      if (!result.isMenuPage) {
        replaceRowsForPage(page, []);
        page.status = 'skip';
        page.itemCount = 0;
        page.statusText = 'Not a menu';
      } else {
        replaceRowsForPage(page, result.items);
        page.status = 'done';
        page.itemCount = result.items.length;
        page.statusText = `Done (${result.items.length})`;
        const lastItem = result.items[result.items.length - 1];
        if (lastItem && lastItem.kategori) {
          lastCategoryRef.value = lastItem.kategori;
        }
      }
    } catch (err) {
      if ((err as { name?: string }).name === 'AbortError') {
        page.status = 'pending';
        page.statusText = 'Cancelled';
        page.errorMsg = '';
        throw err;
      }
      page.status = 'error';
      page.statusText = 'Error';
      page.errorMsg = (err as { message?: string }).message || 'Extraction failed';
      if ((err as ApiError).fatal) {
        throw err;
      }
    } finally {
      renderQueue();
      renderResults();
    }
  }

  async function runExtraction(onlyPageId?: string): Promise<void> {
    if (state.isExtracting) return;

    let targets: PageItem[];
    if (onlyPageId) {
      const target = state.pages.find((p) => p.id === onlyPageId);
      if (!target) return;
      target.checked = true;
      targets = [target];
    } else {
      const checkedPages = state.pages.filter((p) => p.checked);
      if (checkedPages.length === 0) {
        showAlert('Check at least one image or page to extract.', 'warn');
        return;
      }

      // If any checked page is pending/error, process only unfinished pages;
      // if all checked pages are already done/skip, re-process all checked pages.
      const unfinished = checkedPages.filter(
        (p) => p.status === 'pending' || p.status === 'error'
      );
      targets = unfinished.length > 0 ? unfinished : checkedPages;
    }

    hideAlert();
    state.isExtracting = true;
    state.abortController = new AbortController();
    updateExtractionControls(0, targets.length, '');

    let aborted = false;
    let fatalErrorMsg = '';
    const firstIdx = state.pages.findIndex((p) => p.id === targets[0].id);
    const lastCategoryRef = { value: findPreviousCategoryBeforePage(firstIdx) };

    for (let i = 0; i < targets.length; i++) {
      const page = targets[i];
      const pageIdx = state.pages.findIndex((p) => p.id === page.id);
      if (i > 0) {
        const prevCat = findPreviousCategoryBeforePage(pageIdx);
        if (prevCat) lastCategoryRef.value = prevCat;
      }

      updateExtractionControls(
        i,
        targets.length,
        `Processing ${i + 1} of ${targets.length}: ${page.fileName}`
      );

      try {
        await processSinglePage(
          page,
          pageIdx,
          state.abortController.signal,
          lastCategoryRef
        );
      } catch (err) {
        if ((err as { name?: string }).name === 'AbortError') {
          aborted = true;
          break;
        }
        if ((err as ApiError).fatal) {
          fatalErrorMsg = (err as Error).message || 'A fatal Gemini API error occurred.';
          break;
        }
      }

      updateExtractionControls(
        i + 1,
        targets.length,
        `Completed ${i + 1} of ${targets.length}`
      );
    }

    state.isExtracting = false;
    state.abortController = null;
    updateExtractionControls(targets.length, targets.length, '', true);
    renderQueue();
    renderResults();

    if (aborted) {
      showAlert('Extraction cancelled.', 'warn');
    } else if (fatalErrorMsg) {
      showAlert(fatalErrorMsg, 'error');
    } else {
      const errorCount = targets.filter((p) => p.status === 'error').length;
      if (errorCount > 0) {
        showAlert(
          `Extraction finished with ${errorCount} failed page(s). Click "Retry" on any failed card to try again.`,
          'warn'
        );
      }
    }
  }

  function updateExtractionControls(doneCount: number, totalCount: number, labelText: string, finished?: boolean): void {
    const running = state.isExtracting;
    el.extractBtn.disabled = running;
    el.addMoreBtn.disabled = running;
    el.clearQueueBtn.disabled = running;
    el.cancelBtn.classList.toggle('hidden', !running);

    if (running) {
      el.progressWrap.classList.remove('hidden');
      progressTicker.done = doneCount;
      progressTicker.total = totalCount;
      progressTicker.label = labelText || 'Processing...';
      if (progressTicker.timerId === null) {
        progressTicker.startTime = Date.now();
        progressTicker.displayPct = totalCount > 0 ? (doneCount / totalCount) * 100 : 0;
        progressTicker.timerId = setInterval(tickProgress, 150);
      }
      const donePct = totalCount > 0 ? (doneCount / totalCount) * 100 : 0;
      if (progressTicker.displayPct < donePct) progressTicker.displayPct = donePct;
      el.progressBar.classList.add('is-active');
      renderProgressUI();
    } else if (finished) {
      stopProgressTicker();
      progressTicker.displayPct = 100;
      progressTicker.label = 'Done';
      el.progressBar.classList.remove('is-active');
      renderProgressUI();
      setTimeout(() => {
        if (!state.isExtracting) el.progressWrap.classList.add('hidden');
      }, 500);
    }
  }

  // --- Animated progress ---
  // While the AI processes a page, the bar creeps toward ~85% of that page's share
  // so users always see movement, then snaps to the completed share when it finishes.

  const progressTicker = {
    timerId: null as number | null,
    startTime: 0,
    label: 'Processing...',
    done: 0,
    total: 0,
    displayPct: 0,
  };

  function renderProgressUI(): void {
    const total = progressTicker.total;
    const pct = total > 0 ? Math.round(progressTicker.displayPct) : 0;
    const elapsed = Math.max(0, Math.round((Date.now() - progressTicker.startTime) / 1000));
    el.progressText.textContent = `${progressTicker.label} · ${elapsed}s`;
    el.progressPercent.textContent = pct + '%';
    el.progressBar.style.width = progressTicker.displayPct + '%';
  }

  function tickProgress(): void {
    const total = progressTicker.total;
    if (total > 0) {
      const cap = ((progressTicker.done + 0.85) / total) * 100;
      const remaining = cap - progressTicker.displayPct;
      if (remaining > 0.05) {
        progressTicker.displayPct = Math.min(
          cap,
          progressTicker.displayPct + Math.max(remaining * 0.045, 0.15)
        );
      }
    }
    renderProgressUI();
  }

  function stopProgressTicker(): void {
    if (progressTicker.timerId !== null) {
      clearInterval(progressTicker.timerId);
      progressTicker.timerId = null;
    }
  }

  // --- Rendering ---

  function renderQueue(): void {
    if (state.pages.length === 0) {
      el.queueSection.classList.add('hidden');
      el.pageGrid.innerHTML = '';
      return;
    }

    el.queueSection.classList.remove('hidden');
    const checkedCount = state.pages.filter((p) => p.checked).length;
    const doneCount = state.pages.filter((p) => p.status === 'done').length;
    el.queueSummary.textContent = `${state.pages.length} pages/images · ${checkedCount} selected · ${doneCount} done`;

    el.pageGrid.innerHTML = '';

    for (const page of state.pages) {
      const card = document.createElement('div');
      card.className = 'page-card';
      if (!page.checked) card.classList.add('is-unchecked');
      if (page.status === 'processing') card.classList.add('is-processing');

      const thumbWrap = document.createElement('div');
      thumbWrap.className = 'page-thumb-wrap';
      if (page.previewUrl) {
        const img = document.createElement('img');
        img.src = page.previewUrl;
        img.alt = page.fileName;
        thumbWrap.appendChild(img);
        thumbWrap.addEventListener('click', (e) => {
          if ((e.target as HTMLElement).closest('.page-top-controls')) return;
          openLightbox(page.previewUrl, page.fileName);
        });
      } else {
        const badge = document.createElement('div');
        badge.className = 'pdf-fallback-badge';
        badge.textContent = 'PDF';
        thumbWrap.appendChild(badge);
      }

      const topControls = document.createElement('div');
      topControls.className = 'page-top-controls';

      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.className = 'page-check';
      checkbox.checked = page.checked;
      checkbox.disabled = state.isExtracting;
      checkbox.title = 'Include this page in extraction';
      checkbox.addEventListener('change', () => {
        page.checked = checkbox.checked;
        renderQueue();
      });

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'page-remove-btn';
      removeBtn.innerHTML = '&times;';
      removeBtn.disabled = state.isExtracting;
      removeBtn.title = 'Remove this page';
      removeBtn.addEventListener('click', () => {
        state.pages = state.pages.filter((p) => p.id !== page.id);
        state.rows = state.rows.filter((r) => r.pageId !== page.id);
        renderQueue();
        renderResults();
      });

      topControls.appendChild(checkbox);
      topControls.appendChild(removeBtn);
      thumbWrap.appendChild(topControls);

      const body = document.createElement('div');
      body.className = 'page-body';

      const nameEl = document.createElement('div');
      nameEl.className = 'page-name';
      nameEl.textContent = page.fileName;
      nameEl.title = page.fileName;

      const footer = document.createElement('div');
      footer.className = 'page-footer';

      const statusBadge = document.createElement('span');
      statusBadge.className = 'status-badge';
      if (page.status === 'processing') statusBadge.classList.add('is-processing');
      else if (page.status === 'done') statusBadge.classList.add('is-done');
      else if (page.status === 'skip') statusBadge.classList.add('is-skip');
      else if (page.status === 'error') statusBadge.classList.add('is-error');
      statusBadge.textContent = page.statusText;
      footer.appendChild(statusBadge);

      if (
        !state.isExtracting &&
        (page.status === 'error' || page.status === 'done' || page.status === 'skip')
      ) {
        const retryBtn = document.createElement('button');
        retryBtn.type = 'button';
        retryBtn.className = 'retry-btn';
        retryBtn.textContent = 'Retry';
        retryBtn.title = 'Re-extract this page only';
        retryBtn.addEventListener('click', () => runExtraction(page.id));
        footer.appendChild(retryBtn);
      }

      body.appendChild(nameEl);
      body.appendChild(footer);

      if (page.errorMsg) {
        const errEl = document.createElement('div');
        errEl.className = 'page-error-msg';
        errEl.textContent = page.errorMsg;
        body.appendChild(errEl);
      }

      card.appendChild(thumbWrap);
      card.appendChild(body);
      el.pageGrid.appendChild(card);
    }
  }

  function getCsvOptions(): { taxMode: TaxMode; useExcelFormulas: boolean } {
    return {
      taxMode: state.taxMode,
      useExcelFormulas: state.useExcelFormulas,
    };
  }

  function updateTaxModeUI(): void {
    const isInclude = state.taxMode === 'include';
    for (const btn of el.taxModeButtons) {
      const active = btn.dataset.taxMode === state.taxMode;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    }

    // Highlight which column is the editable price input for the current mode
    el.thDpp.classList.toggle('th-input-col', !isInclude);
    el.thAfterTax.classList.toggle('th-input-col', isInclude);
  }

  function setTaxMode(mode: string): void {
    const normalized: TaxMode = mode === 'include' ? 'include' : 'exclude';
    if (state.taxMode === normalized) return;
    state.taxMode = normalized;
    try {
      localStorage.setItem(STORAGE_KEYS.TAX_MODE, normalized);
    } catch (_err) {}
    updateTaxModeUI();
    renderResults();
  }

  function getOrderedRows(): RowItem[] {
    if (el.groupCategoryCheckbox.checked) {
      return Utils.groupItemsByCategory(state.rows);
    }
    return state.rows.slice();
  }

  /**
   * Parse an RFC 4180 CSV string (quoted fields, escaped quotes) into a 2D array of cells.
   * Used only to render the CSV preview; the exported CSV string itself is untouched.
   */
  function parseCsvText(csv: string): string[][] {
    const rows: string[][] = [];
    let cells: string[] = [];
    let cell = '';
    let inQuotes = false;

    for (let i = 0; i < csv.length; i++) {
      const ch = csv[i];
      if (inQuotes) {
        if (ch === '"') {
          if (csv[i + 1] === '"') {
            cell += '"';
            i++;
          } else {
            inQuotes = false;
          }
        } else {
          cell += ch;
        }
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        cells.push(cell);
        cell = '';
      } else if (ch === '\n') {
        cells.push(cell);
        rows.push(cells);
        cells = [];
        cell = '';
      } else if (ch !== '\r') {
        cell += ch;
      }
    }
    if (cell !== '' || cells.length > 0) {
      cells.push(cell);
      rows.push(cells);
    }
    return rows;
  }

  /**
   * Render the built CSV string as a readable, spreadsheet-like table.
   * This is a preview only — the CSV used for copy/download is built by Utils.buildCsv as-is.
   */
  function renderCsvPreview(csv: string): void {
    el.csvPreview.innerHTML = '';
    if (!csv) return;

    const rows = parseCsvText(csv);
    if (rows.length === 0) return;

    const table = document.createElement('table');
    table.className = 'csv-preview-table';
    table.setAttribute('aria-label', 'CSV preview');

    rows.forEach((cells, rowIdx) => {
      const tr = document.createElement('tr');
      for (const cellText of cells) {
        const cellNode = document.createElement(rowIdx === 0 ? 'th' : 'td');
        cellNode.textContent = cellText;
        if (rowIdx > 0 && cellText !== '' && (cellText[0] === '=' || /^[0-9]/.test(cellText))) {
          cellNode.classList.add('is-num');
        }
        tr.appendChild(cellNode);
      }
      table.appendChild(tr);
    });

    el.csvPreview.appendChild(table);
  }

  function updateSummaryAndCsvPreview(): void {
    const ordered = getOrderedRows();
    const categorySet = new Set(
      ordered
        .map((r) => Utils.cleanCategory(r.kategori) || '')
        .filter(Boolean)
    );
    el.resultsSummary.textContent = `${ordered.length} products · ${categorySet.size} categories`;
    renderCsvPreview(Utils.buildCsv(ordered, getCsvOptions()));
  }

  function formatNumberCell(val: number | string | null | undefined): string {
    return val === 0 || (val !== '' && val !== null && val !== undefined) ? String(val) : '';
  }

  function renderResults(focusRowId?: string): void {
    if (state.rows.length === 0) {
      el.resultsSection.classList.add('hidden');
      el.resultTbody.innerHTML = '';
      el.csvPreview.innerHTML = '';
      return;
    }

    el.resultsSection.classList.remove('hidden');
    const ordered = getOrderedRows();
    const isInclude = state.taxMode === 'include';
    el.resultTbody.innerHTML = '';

    ordered.forEach((row, index) => {
      const tr = document.createElement('tr');
      tr.dataset.rowId = row.id;

      // item_code column (1..N)
      const tdCode = document.createElement('td');
      tdCode.className = 'col-code';
      tdCode.textContent = String(index + 1);

      // kategori column
      const tdCat = document.createElement('td');
      tdCat.className = 'col-cat';
      const catInput = document.createElement('input');
      catInput.type = 'text';
      catInput.className = 'cell-input';
      catInput.value = row.kategori || '';
      catInput.placeholder = 'KATEGORI';
      catInput.addEventListener('input', () => {
        row.kategori = catInput.value;
        updateSummaryAndCsvPreview();
      });
      catInput.addEventListener('change', () => {
        const cleaned = Utils.cleanCategory(catInput.value);
        if (cleaned) {
          row.kategori = cleaned;
          catInput.value = cleaned;
        }
        updateSummaryAndCsvPreview();
        if (el.groupCategoryCheckbox.checked) {
          renderResults();
        }
      });
      tdCat.appendChild(catInput);

      // Nama_Produk column
      const tdName = document.createElement('td');
      tdName.className = 'col-name';
      const nameInput = document.createElement('input');
      nameInput.type = 'text';
      nameInput.className = 'cell-input';
      nameInput.value = row.Nama_Produk || '';
      nameInput.placeholder = 'Nama produk';
      nameInput.addEventListener('input', () => {
        row.Nama_Produk = nameInput.value;
        updateSummaryAndCsvPreview();
      });
      nameInput.addEventListener('change', () => {
        row.Nama_Produk = Utils.cleanProductName(nameInput.value);
        nameInput.value = row.Nama_Produk;
        updateSummaryAndCsvPreview();
      });
      tdName.appendChild(nameInput);

      // Price & tax columns
      const rawPrice = row.harga !== undefined ? row.harga : row.dpp;
      const calc = Utils.calculateTaxColumns(rawPrice, state.taxMode);

      const tdDpp = document.createElement('td');
      tdDpp.className = 'col-dpp';
      const tdTax = document.createElement('td');
      tdTax.className = 'col-tax';
      const tdAfterTax = document.createElement('td');
      tdAfterTax.className = 'col-after';

      function createSourcePriceInput(onRecalc: (nextCalc: TaxColumnsResult) => void): HTMLInputElement {
        const priceInput = document.createElement('input');
        priceInput.type = 'text';
        priceInput.inputMode = 'numeric';
        priceInput.className = 'cell-input is-num';
        priceInput.value = formatNumberCell(rawPrice);
        priceInput.placeholder = '0';
        priceInput.addEventListener('input', () => {
          const parsed = Utils.parsePrice(priceInput.value);
          const nextVal = parsed !== '' ? parsed : priceInput.value.trim();
          row.harga = nextVal;
          row.dpp = nextVal;
          onRecalc(Utils.calculateTaxColumns(nextVal, state.taxMode));
          updateSummaryAndCsvPreview();
        });
        priceInput.addEventListener('change', () => {
          const parsed = Utils.parsePrice(priceInput.value);
          row.harga = parsed;
          row.dpp = parsed;
          priceInput.value = formatNumberCell(parsed);
          onRecalc(Utils.calculateTaxColumns(parsed, state.taxMode));
          updateSummaryAndCsvPreview();
        });
        return priceInput;
      }

      if (isInclude) {
        const dppSpan = document.createElement('span');
        dppSpan.className = 'cell-calc';
        dppSpan.textContent = formatNumberCell(calc.dpp);
        tdDpp.appendChild(dppSpan);

        const taxSpan = document.createElement('span');
        taxSpan.className = 'cell-calc';
        taxSpan.textContent = formatNumberCell(calc.pajak);
        tdTax.appendChild(taxSpan);

        const afterInput = createSourcePriceInput((nextCalc) => {
          dppSpan.textContent = formatNumberCell(nextCalc.dpp);
          taxSpan.textContent = formatNumberCell(nextCalc.pajak);
        });
        tdAfterTax.appendChild(afterInput);
      } else {
        const taxSpan = document.createElement('span');
        taxSpan.className = 'cell-calc';
        taxSpan.textContent = formatNumberCell(calc.pajak);

        const afterSpan = document.createElement('span');
        afterSpan.className = 'cell-calc';
        afterSpan.textContent = formatNumberCell(calc.hargaSetelahPajak);

        const dppInput = createSourcePriceInput((nextCalc) => {
          taxSpan.textContent = formatNumberCell(nextCalc.pajak);
          afterSpan.textContent = formatNumberCell(nextCalc.hargaSetelahPajak);
        });
        tdDpp.appendChild(dppInput);
        tdTax.appendChild(taxSpan);
        tdAfterTax.appendChild(afterSpan);
      }

      // Sumber column
      const tdSrc = document.createElement('td');
      tdSrc.className = 'col-src';
      const pageRef = state.pages.find((p) => p.id === row.pageId);
      if (pageRef && pageRef.previewUrl) {
        const srcBtn = document.createElement('button');
        srcBtn.type = 'button';
        srcBtn.className = 'src-badge-btn';
        srcBtn.textContent = row.sourceLabel || 'Sumber';
        srcBtn.title = 'Click to view the source image: ' + pageRef.fileName;
        srcBtn.addEventListener('click', () => {
          openLightbox(pageRef.previewUrl, pageRef.fileName);
        });
        tdSrc.appendChild(srcBtn);
      } else {
        const span = document.createElement('span');
        span.className = 'src-badge-btn';
        span.style.cursor = 'default';
        span.textContent = row.sourceLabel || 'Manual';
        tdSrc.appendChild(span);
      }

      // Delete row action
      const tdAct = document.createElement('td');
      tdAct.className = 'col-act';
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'icon-btn';
      delBtn.innerHTML = '&times;';
      delBtn.title = 'Delete this row';
      delBtn.addEventListener('click', () => {
        state.rows = state.rows.filter((r) => r.id !== row.id);
        renderResults();
      });
      tdAct.appendChild(delBtn);

      tr.appendChild(tdCode);
      tr.appendChild(tdCat);
      tr.appendChild(tdName);
      tr.appendChild(tdDpp);
      tr.appendChild(tdTax);
      tr.appendChild(tdAfterTax);
      tr.appendChild(tdSrc);
      tr.appendChild(tdAct);
      el.resultTbody.appendChild(tr);

      if (focusRowId && row.id === focusRowId) {
        setTimeout(() => catInput.focus(), 0);
      }
    });

    updateSummaryAndCsvPreview();
  }

  function switchTab(tab: TabName): void {
    state.activeTab = tab;
    const isTable = tab === 'table';
    el.tabTableBtn.classList.toggle('active', isTable);
    el.tabTableBtn.setAttribute('aria-selected', String(isTable));
    el.tabCsvBtn.classList.toggle('active', !isTable);
    el.tabCsvBtn.setAttribute('aria-selected', String(!isTable));
    el.tablePanel.classList.toggle('hidden', !isTable);
    el.csvPanel.classList.toggle('hidden', isTable);
    if (!isTable) {
      updateSummaryAndCsvPreview();
    }
  }

  // --- Lightbox ---

  function openLightbox(src: string, title: string): void {
    if (!src) return;
    el.lightboxImg.src = src;
    el.lightboxTitle.textContent = title || 'Preview';
    el.lightboxModal.classList.remove('hidden');
  }

  function closeLightbox(): void {
    el.lightboxModal.classList.add('hidden');
    el.lightboxImg.src = '';
  }

  // --- Export Actions ---

  async function copyCsvToClipboard(): Promise<void> {
    const csv = Utils.buildCsv(getOrderedRows(), getCsvOptions());
    if (!csv) return;

    const prevText = el.copyCsvBtn.textContent;
    let copied = false;

    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(csv);
        copied = true;
      } catch (_err) {
        copied = false;
      }
    }

    if (!copied) {
      const ta = document.createElement('textarea');
      ta.value = csv;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        copied = document.execCommand('copy');
      } catch (_err) {
        copied = false;
      }
      document.body.removeChild(ta);
    }

    if (copied) {
      el.copyCsvBtn.textContent = 'Copied!';
      setTimeout(() => {
        el.copyCsvBtn.textContent = prevText;
      }, 1800);
    } else {
      showAlert('Could not copy the CSV automatically. Please copy it from the CSV Preview tab.', 'warn');
    }
  }

  function downloadCsv(): void {
    const csv = Utils.buildCsv(getOrderedRows(), getCsvOptions());
    if (!csv) return;

    const firstBase = state.pages[0]?.baseName || 'menu';
    const modeSuffix = state.taxMode === 'include' ? 'INCLUDE' : 'EXCLUDE';
    const fileName = `${firstBase}(${modeSuffix}).csv`;

    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // --- Event Listeners ---

  function bindEvents(): void {
    el.closeAlertBtn.addEventListener('click', hideAlert);

    // Dropzone click & keyboard
    el.dropzone.addEventListener('click', () => el.fileInput.click());
    el.dropzone.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        el.fileInput.click();
      }
    });

    el.fileInput.addEventListener('change', async () => {
      if (el.fileInput.files && el.fileInput.files.length > 0) {
        await handleIncomingFiles(el.fileInput.files);
        el.fileInput.value = '';
      }
    });

    // Drag & Drop
    el.dropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      el.dropzone.classList.add('is-dragover');
    });

    el.dropzone.addEventListener('dragleave', () => {
      el.dropzone.classList.remove('is-dragover');
    });

    el.dropzone.addEventListener('drop', async (e) => {
      e.preventDefault();
      el.dropzone.classList.remove('is-dragover');
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        await handleIncomingFiles(e.dataTransfer.files);
      }
    });

    // Clipboard Paste (Ctrl+V) for images
    window.addEventListener('paste', async (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      const imageFiles: File[] = [];
      for (const item of items) {
        if (item.kind === 'file' && item.type.startsWith('image/')) {
          const blob = item.getAsFile();
          if (blob) {
            state.clipboardCounter += 1;
            const ext = (item.type.split('/')[1] || 'png').replace(/[^a-z0-9]/gi, '');
            const namedFile = new File(
              [blob],
              `Clipboard-${state.clipboardCounter}.${ext || 'png'}`,
              { type: item.type }
            );
            imageFiles.push(namedFile);
          }
        }
      }
      if (imageFiles.length > 0) {
        e.preventDefault();
        await handleIncomingFiles(imageFiles);
      }
    });

    // Queue actions
    el.addMoreBtn.addEventListener('click', () => el.fileInput.click());

    el.clearQueueBtn.addEventListener('click', () => {
      if (state.isExtracting) return;
      state.pages = [];
      state.rows = [];
      hideAlert();
      renderQueue();
      renderResults();
    });

    el.extractBtn.addEventListener('click', () => runExtraction());

    el.cancelBtn.addEventListener('click', () => {
      if (state.abortController) {
        state.abortController.abort();
      }
    });

    // Results & tax mode actions
    for (const btn of el.taxModeButtons) {
      btn.addEventListener('click', () => setTaxMode(btn.dataset.taxMode || 'exclude'));
    }
    el.groupCategoryCheckbox.addEventListener('change', () => renderResults());
    el.excelFormulaCheckbox.addEventListener('change', () => {
      state.useExcelFormulas = el.excelFormulaCheckbox.checked;
      updateSummaryAndCsvPreview();
    });

    el.addRowBtn.addEventListener('click', () => {
      const lastCat = state.rows.length > 0 ? state.rows[state.rows.length - 1].kategori : '';
      const newRow: RowItem = {
        id: genId('row'),
        pageId: null,
        sourceLabel: 'Manual',
        kategori: lastCat || '',
        Nama_Produk: '',
        harga: '',
        dpp: '',
      };
      state.rows.push(newRow);
      switchTab('table');
      renderResults(newRow.id);
    });

    el.tabTableBtn.addEventListener('click', () => switchTab('table'));
    el.tabCsvBtn.addEventListener('click', () => switchTab('csv'));
    el.copyCsvBtn.addEventListener('click', copyCsvToClipboard);
    el.downloadCsvBtn.addEventListener('click', downloadCsv);

    // Lightbox close
    el.lightboxCloseBtn.addEventListener('click', closeLightbox);
    el.lightboxBackdrop.addEventListener('click', closeLightbox);
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !el.lightboxModal.classList.contains('hidden')) {
        closeLightbox();
      }
    });
  }

  // Expose tiny debug hook for automated browser tests without polluting normal usage
  window.__MENU_EXTRACTOR_STATE__ = state;

  initSettings();
  bindEvents();
})();
