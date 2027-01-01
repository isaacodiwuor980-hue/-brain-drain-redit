const MAX_EDGE = 1600;
const MAX_SOURCE_BYTES = 20 * 1024 * 1024;
const MAX_STORED_CHARS = 1_400_000; // about 1MB of image data

const asDataUrl = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });

/** Largest size with the same shape whose longest side is at most `max`. */
export function fitWithin(width: number, height: number, max = MAX_EDGE) {
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.round(width * scale), height: Math.round(height * scale) };
}

/** Scales a photo down so people don't have to resize it before choosing it. */
export async function shrinkImage(file: File): Promise<string> {
  if (!file.type.startsWith("image/")) throw new Error("Please choose an image.");
  if (file.size > MAX_SOURCE_BYTES) throw new Error("Please choose an image under 20MB.");
  let result: string | null = null;
  if (typeof createImageBitmap === "function") {
    const bitmap = await createImageBitmap(file).catch(() => null);
    if (bitmap) {
      const size = fitWithin(bitmap.width, bitmap.height);
      const canvas = Object.assign(document.createElement("canvas"), size);
      const context = canvas.getContext("2d");
      if (context) {
        // JPEG has no transparency, so transparent areas become white.
        context.fillStyle = "#fff";
        context.fillRect(0, 0, size.width, size.height);
        context.drawImage(bitmap, 0, 0, size.width, size.height);
        result = canvas.toDataURL("image/jpeg", 0.82);
      }
      bitmap.close();
    }
  }
  result ??= await asDataUrl(file);
  if (result.length > MAX_STORED_CHARS) throw new Error("That image is too large. Try a smaller one.");
  return result;
}

/** Opens the photo picker and returns the chosen file. */
export function pickImageFile(onFile: (file: File) => void) {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = "image/*";
  input.onchange = () => { const file = input.files?.[0]; if (file) onFile(file); };
  input.click();
}
