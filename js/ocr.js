// Local OCR via Tesseract.js (WASM in a Web Worker). Nothing leaves the browser
// except the one-time download of the English language data (data, not code).
// The worker script and WASM core are self-hosted under vendor/tesseract/.

const BASE = import.meta.env?.BASE_URL || '/';
const abs = p => new URL(`${BASE}${p}`, location.href).href;

// Create one worker for a batch; caller must terminate() it.
export async function createOcrWorker(onProgress) {
  const { default: Tesseract } = await import('tesseract.js/dist/tesseract.esm.min.js');
  const { createWorker } = Tesseract;
  return createWorker('eng', 1, {
    workerPath: abs('vendor/tesseract/worker.min.js'),
    corePath: abs('vendor/tesseract/'),
    logger: m => onProgress?.(m),
  });
}

function loadImage(blob) {
  return new Promise((resolveImg, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolveImg(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not decode image')); };
    img.src = url;
  });
}

// Grayscale + auto-invert dark mode + contrast stretch. `variant` flips the
// inversion decision for the retry pass. The original blob is left untouched.
export async function preprocess(blob, { variant = 0 } = {}) {
  const img = await loadImage(blob);
  // Upscale small screenshots; cap large ones to keep iOS memory in check.
  const scale = img.width < 1000 ? 2 : img.width > 2400 ? 2400 / img.width : 1;
  const w = Math.round(img.width * scale);
  const h = Math.round(img.height * scale);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h);
  const px = data.data;
  let sum = 0;
  let min = 255;
  let max = 0;
  const gray = new Uint8ClampedArray(w * h);
  for (let i = 0, j = 0; i < px.length; i += 4, j++) {
    const g = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
    gray[j] = g;
    sum += g;
    if (g < min) min = g;
    if (g > max) max = g;
  }
  const dark = sum / gray.length < 110;
  const invert = variant ? !dark : dark;
  const range = Math.max(1, max - min);
  for (let i = 0, j = 0; i < px.length; i += 4, j++) {
    let g = ((gray[j] - min) * 255) / range;
    if (invert) g = 255 - g;
    px[i] = px[i + 1] = px[i + 2] = g;
  }
  ctx.putImageData(data, 0, 0);
  return { canvas, width: w, height: h, dark };
}

// Flatten blocks → paragraphs → lines → words, keeping bounding boxes.
export function flattenWords(data) {
  const words = [];
  for (const b of data.blocks || []) {
    for (const p of b.paragraphs || []) {
      for (const l of p.lines || []) {
        for (const w of l.words || []) {
          words.push({ text: w.text, conf: w.confidence, ...w.bbox });
        }
      }
    }
  }
  return words;
}

export async function recognize(worker, blob, opts = {}) {
  const { canvas, width, height, dark } = await preprocess(blob, opts);
  const { data } = await worker.recognize(canvas, {}, { blocks: true, text: true });
  return { words: flattenWords(data), width, height, text: data.text || '', dark };
}
