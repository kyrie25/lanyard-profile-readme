const nameplateCacheNamespace = "{lanyard:nameplates:v1}";

export const nameplateCacheHash = `${nameplateCacheNamespace}:images`;
export const nameplateCacheOrder = `${nameplateCacheNamespace}:order`;
export const nameplateCacheLimit = 16;
export const maxNameplateWebpBytes = 650_000;

export function nameplateDispatchKey(sku: string): string {
  return `${nameplateCacheNamespace}:job:${sku}`;
}

export function isNameplateSku(value: unknown): value is string {
  return typeof value === "string" && /^[1-9]\d{16,19}$/.test(value);
}
