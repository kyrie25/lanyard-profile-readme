import { getCloudflareContext } from "@opennextjs/cloudflare";
import { loadImageDataUrl, type ImageDataUrl } from "@/features/card/server/image-data";
import {
  isNameplateSku,
  maxNameplateWebpBytes,
  nameplateCacheHash,
  nameplateDispatchKey,
} from "@/server/nameplate-cache-config";
import redis from "@/server/redis";
import type { LanyardTypes } from "@/types/lanyard";

export type NameplateCacheStatus = "HIT" | "MISS" | "UNAVAILABLE";

async function dispatchConversion(sku: string, token: string): Promise<void> {
  if (!(await redis.setIfAbsent(nameplateDispatchKey(sku), "pending", 300))) return;

  const response = await fetch(
    "https://api.github.com/repos/kyrie25/lanyard-profile-readme/actions/workflows/nameplate.yml/dispatches",
    {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${token}`,
        "Accept": "application/vnd.github+json",
        "Content-Type": "application/json",
        "User-Agent": "lanyard-profile-readme",
      },
      body: JSON.stringify({ ref: "main", inputs: { sku } }),
      signal: AbortSignal.timeout(5000),
    },
  );
  if (!response.ok) console.error("Nameplate workflow dispatch failed", response.status);
}

async function loadAnimatedNameplate(sku: string): Promise<{ src?: ImageDataUrl; status: NameplateCacheStatus }> {
  try {
    const bytes = await redis.hgetBuffer(nameplateCacheHash, sku);
    if (bytes?.length && bytes.length <= maxNameplateWebpBytes) {
      return { src: `data:image/webp;base64,${bytes.toString("base64")}`, status: "HIT" };
    }

    const token = process.env.NAMEPLATE_GITHUB_TOKEN;
    if (token) {
      const { ctx } = getCloudflareContext();
      ctx.waitUntil(dispatchConversion(sku, token).catch(() => console.error("Nameplate workflow dispatch failed")));
      return { status: "MISS" };
    }
  } catch {
    // A cache or dispatch failure still allows the static card to render.
  }
  return { status: "UNAVAILABLE" };
}

export async function loadNameplateAsset(
  nameplate: LanyardTypes.Nameplate,
  animated: boolean,
): Promise<{ src?: ImageDataUrl; status?: NameplateCacheStatus }> {
  const animation =
    animated && isNameplateSku(nameplate.sku_id) ? await loadAnimatedNameplate(nameplate.sku_id) : undefined;
  if (animation?.src) return animation;

  return {
    src: await loadImageDataUrl(`https://cdn.discordapp.com/assets/collectibles/${nameplate.asset}static.png`),
    status: animation?.status,
  };
}
