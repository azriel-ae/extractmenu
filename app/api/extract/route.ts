import { GoogleGenAI, Type } from "@google/genai";
import { z } from "zod";
import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";
export const maxDuration = 60;

const requestWindow = new Map<string, { count: number; resetAt: number }>();
const RATE_LIMIT = 40;
const RATE_WINDOW_MS = 60_000;

const requestSchema = z.object({
  mimeType: z.string().regex(/^image\/(jpeg|png|webp)$/),
  data: z.string().min(100).max(5_500_000),
  lastCategory: z.string().max(120).optional().default(""),
});

const responseSchema = {
  type: Type.OBJECT,
  properties: {
    is_menu_page: { type: Type.BOOLEAN },
    items: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          kategori: { type: Type.STRING },
          Nama_Produk: { type: Type.STRING },
          dpp: { type: Type.INTEGER },
        },
        required: ["kategori", "Nama_Produk", "dpp"],
      },
    },
  },
  required: ["is_menu_page", "items"],
};

function prompt(lastCategory: string) {
  return [
    "Anda adalah sistem ekstraksi data menu restoran yang sangat presisi.",
    "Ekstrak seluruh daftar menu beserta harga dari gambar ini ke JSON sesuai schema.",
    "ATURAN KETAT:",
    "1. Tata letak bisa zig-zag, kolase, grid, tabel, daftar menyamping, atau harga berada di kiri/atas/bawah nama. Cocokkan nama dan harga berdasarkan kedekatan posisi visual.",
    "2. Jika halaman bukan daftar menu (sampul, doa, alamat/kontak tanpa item dan harga), kembalikan is_menu_page false dan items kosong.",
    "3. kategori harus HURUF KAPITAL, hapus awalan Menu dan tanda baca akhir. Satu halaman dapat memiliki beberapa kategori.",
    lastCategory ? `Jika halaman lanjutan tanpa judul kategori, gunakan kategori sebelumnya: ${lastCategory}.` : 'Jika kategori tidak tertulis, pilih kategori paling sesuai atau LAINNYA.',
    "4. Nama_Produk gunakan Title Case. Gabungkan cara masak/penyajian dalam satu nama bila satu harga. Pisahkan varian dengan harga berbeda menjadi baris terpisah dengan nama induk. Untuk daftar inline, awali nama dengan nama kelompok.",
    "5. Jika beberapa varian rasa memiliki satu harga sama, gabungkan dalam tanda kurung dipisah / . Abaikan rincian bahan paket, nomor telepon, alamat, media sosial, dan catatan PPN.",
    "6. dpp adalah harga Rupiah persis sebagai bilangan bulat tanpa pemisah. Jangan menambahkan PPN.",
  ].join("\n");
}

export async function POST(request: NextRequest) {
  const origin = request.headers.get("origin");
  const host = request.headers.get("host");
  if (origin) {
    try {
      if (new URL(origin).host !== host) return NextResponse.json({ error: "Permintaan lintas origin tidak diizinkan." }, { status: 403 });
    } catch { return NextResponse.json({ error: "Origin tidak valid." }, { status: 403 }); }
  }
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  const now = Date.now();
  const bucket = requestWindow.get(forwarded);
  if (!bucket || bucket.resetAt <= now) requestWindow.set(forwarded, { count: 1, resetAt: now + RATE_WINDOW_MS });
  else if (bucket.count >= RATE_LIMIT) return NextResponse.json({ error: "Terlalu banyak permintaan. Tunggu sebentar lalu coba lagi." }, { status: 429 });
  else bucket.count += 1;
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return NextResponse.json({ error: "Konfigurasi layanan AI belum tersedia di server." }, { status: 500 });
  let input: z.infer<typeof requestSchema>;
  try {
    input = requestSchema.parse(await request.json());
  } catch {
    return NextResponse.json({ error: "Data halaman tidak valid atau ukurannya melewati batas." }, { status: 400 });
  }
  try {
    const ai = new GoogleGenAI({ apiKey });
    const result = await ai.models.generateContent({
      model: "gemini-3.5-flash-lite",
      contents: [{ role: "user", parts: [
        { text: prompt(input.lastCategory) },
        { inlineData: { mimeType: input.mimeType, data: input.data } },
      ] }],
      config: {
        responseMimeType: "application/json",
        responseSchema,
      },
    });
    const text = result.text;
    if (!text) return NextResponse.json({ error: "Model tidak mengembalikan hasil ekstraksi." }, { status: 502 });
    let parsed: unknown;
    try { parsed = JSON.parse(text); } catch { return NextResponse.json({ error: "Format hasil ekstraksi tidak valid." }, { status: 502 }); }
    const output = z.object({ is_menu_page: z.boolean(), items: z.array(z.object({ kategori: z.string(), Nama_Produk: z.string(), dpp: z.number().int().nonnegative() })) }).safeParse(parsed);
    if (!output.success) return NextResponse.json({ error: "Struktur hasil ekstraksi tidak sesuai." }, { status: 502 });
    return NextResponse.json({ result: output.data }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Layanan AI gagal memproses halaman.";
    const status = /429|RESOURCE_EXHAUSTED/i.test(message) ? 429 : /503|UNAVAILABLE|overloaded/i.test(message) ? 503 : 502;
    return NextResponse.json({ error: status === 429 ? "Batas penggunaan AI tercapai." : status === 503 ? "Layanan AI sedang sibuk." : "Ekstraksi gagal diproses. Coba ulangi halaman." }, { status });
  }
}
