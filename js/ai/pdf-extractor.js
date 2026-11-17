const PDFJS_VERSION = "4.10.38";
let pdfjsPromise;

async function loadPdfJs() {
  if (!pdfjsPromise) {
    pdfjsPromise = (async () => {
      const sources = [
        { module: `https://cdnjs.cloudflare.com/ajax/libs/pdf.js/${PDFJS_VERSION}/pdf.min.mjs`, worker: `https://cdnjs.cloudflare.com/ajax/libs/pdf.js/${PDFJS_VERSION}/pdf.worker.min.mjs` },
        { module: `https://cdn.jsdelivr.net/npm/pdfjs-dist@${PDFJS_VERSION}/build/pdf.min.mjs`, worker: `https://cdn.jsdelivr.net/npm/pdfjs-dist@${PDFJS_VERSION}/build/pdf.worker.min.mjs` }
      ];
      for (const source of sources) {
        try {
          const pdfjs = await import(source.module);
          pdfjs.GlobalWorkerOptions.workerSrc = source.worker;
          return pdfjs;
        } catch { /* Try the next CDN mirror. */ }
      }
      throw new Error("تعذّر تحميل محرك قراءة PDF. يلزم اتصال بالإنترنت في أول استخدام لهذه الميزة.");
    })().catch((error) => { pdfjsPromise = null; throw error; });
  }
  return pdfjsPromise;
}

export async function extractPdfText(blob, options = {}) {
  if (!(blob instanceof Blob)) {
    throw new Error("الملف المحدد ليس ملف PDF صالحاً.");
  }
  if (blob.size > 20 * 1024 * 1024) throw new Error("حجم ملف PDF أكبر من حد المعالجة الآمن (20 ميغابايت). الملف الأصلي محفوظ كما هو.");
  const maxPages = Math.max(1, Math.min(Number(options.maxPages) || 80, 150));
  const maxCharacters = Math.max(10000, Math.min(Number(options.maxCharacters) || 800000, 1500000));
  const pdfjs = await loadPdfJs();
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const pdf = await pdfjs.getDocument({ data: bytes }).promise;
  const pageCount = Math.min(pdf.numPages, maxPages);
  const pages = [];
  let characterCount = 0;
  for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
    const page = await pdf.getPage(pageNumber);
    const content = await page.getTextContent();
    const text = content.items.map((item) => item.str || "").join(" ").replace(/\s+/g, " ").trim();
    if (text) {
      pages.push({ page: pageNumber, text });
      characterCount += text.length;
    }
    if (characterCount >= maxCharacters) break;
  }
  const text = pages.map((item) => `[صفحة ${item.page}]\n${item.text}`).join("\n\n").slice(0, maxCharacters);
  if (!text.trim()) {
    throw new Error("لم أجد نصاً قابلاً للاستخراج في PDF. قد يكون الملف ممسوحاً ضوئياً ويحتاج OCR.");
  }
  return {
    text,
    pagesExtracted: pages.length,
    totalPages: pdf.numPages,
    truncated: pdf.numPages > pageCount || characterCount > maxCharacters,
    characterCount: text.length
  };
}
