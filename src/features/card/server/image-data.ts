import type { ImagesBinding } from "@cloudflare/workers-types";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { readResponseBytes } from "@/features/card/server/read-response-bytes";

export type ImageDataUrl = `data:image/${string};base64,${string}`;
const maxImageBytes = 8_000_000;
const maxImagePixels = 4096 * 4096;

function getImagesBinding(): ImagesBinding | undefined {
  try {
    return getCloudflareContext().env.IMAGES as ImagesBinding | undefined;
  } catch {
    return undefined;
  }
}

export async function loadImageDataUrl(url: string, width?: number): Promise<ImageDataUrl | undefined> {
  try {
    const response = await fetch(url, { cache: "force-cache", signal: AbortSignal.timeout(5000) });
    const bytes = await readResponseBytes(response, maxImageBytes);
    if (!bytes) return undefined;

    const images = getImagesBinding();
    if (images) {
      const input = new Blob([new Uint8Array(bytes)]);
      const stream = () => input.stream() as unknown as Parameters<ImagesBinding["info"]>[0];
      const info = await images.info(stream());
      if ("width" in info && info.width * info.height > maxImagePixels) return undefined;
      const subtype = /^image\/(.+)$/.exec(info.format)?.[1];
      if (!subtype) return undefined;
      if (width === undefined) return `data:image/${subtype};base64,${bytes.toString("base64")}`;

      const transformed = await images
        .input(stream())
        .transform({ width, height: width * 2, fit: "contain" })
        .output({ format: "image/webp", quality: 50, anim: true });
      const webp = await readResponseBytes(transformed.response() as unknown as Response, maxImageBytes);
      return webp ? `data:image/webp;base64,${webp.toString("base64")}` : undefined;
    }

    const { default: sharp } = await import("sharp");
    const image = sharp(bytes, { animated: true, limitInputPixels: maxImagePixels });
    if (width === undefined) {
      const { mediaType } = await image.metadata();
      const subtype = /^image\/(.+)$/.exec(mediaType ?? "")?.[1];
      return subtype ? `data:image/${subtype};base64,${bytes.toString("base64")}` : undefined;
    }

    const webp = await image.resize({ width, height: width * 2, fit: "inside" }).webp({ quality: 50 }).toBuffer();
    return `data:image/webp;base64,${webp.toString("base64")}`;
  } catch {
    return undefined;
  }
}
