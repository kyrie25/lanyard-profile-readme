import { presenceFixture } from "./fixtures/presence";

import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { renderCard } from "@/features/card/server/render-card";
import redis from "@/server/redis";
import type { LanyardTypes } from "@/types/lanyard";

vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: vi.fn() }));

const png = sharp({ create: { width: 4, height: 4, channels: 3, background: "#123456" } })
  .png()
  .toBuffer();
const nameplate: LanyardTypes.Nameplate = {
  asset: "nameplates/pearly_waves/1544102714131091496/",
  label: "Pearly Waves",
  palette: "cobalt",
  sku_id: "1544102714131091496",
  expires_at: null,
};
const nameplateUrl = `https://cdn.discordapp.com/assets/collectibles/${nameplate.asset}static.png`;

function mockImageFetch(missingUrl?: string) {
  const fetchImage = vi.fn(async (url: string) =>
    url === missingUrl ? new Response("Not Found", { status: 404 }) : new Response(new Uint8Array(await png)),
  );
  vi.stubGlobal("fetch", fetchImage);
  return fetchImage;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.mocked(getCloudflareContext).mockReset();
});

describe("card rendering pipeline", () => {
  it("shrinks to the profile and skips assets for hidden Spotify, clan, and status", async () => {
    const body = structuredClone(presenceFixture);
    const [status] = body.data.activities;
    status.emoji = { id: 123, name: "fixture-emoji", animated: false };
    body.data.activities = [status, { ...status, type: 2, name: "Spotify", id: "spotify" }];
    body.data.listening_to_spotify = true;
    const fetchImage = mockImageFetch();

    const { svg } = await renderCard(body, {
      optimized: false,
      hideActivity: "whenNotUsed",
      hideSpotify: "true",
      hideClan: "true",
      hideStatus: "true",
    });

    expect(svg).toMatch(/^<svg[^>]+height="80"/);
    expect(svg).not.toContain("Fixture Song");
    expect(svg).not.toContain("Fixture status");
    expect(svg).toMatch(/src="data:image\/webp;base64,[^"]+" alt="User Avatar"/);
    expect(fetchImage.mock.calls.map(([url]) => url)).toEqual([
      "https://cdn.discordapp.com/avatars/368399721494216706/fixture-avatar.webp?size=256",
    ]);
  });

  it("renders Spotify from its presence payload when the activity list is empty", async () => {
    const body = structuredClone(presenceFixture);
    body.data.activities = [];
    body.data.listening_to_spotify = true;
    const fetchImage = mockImageFetch();

    const { svg } = await renderCard(body, { optimized: false, hideProfile: "true" });

    expect(svg).toMatch(/^<svg[^>]+height="130"/);
    expect(svg).toContain("Fixture Song");
    expect(fetchImage.mock.calls.map(([url]) => url)).toEqual(["https://example.com/album.png"]);
  });

  it("omits artwork and tint when activity and the nameplate are hidden", async () => {
    const body = structuredClone(presenceFixture);
    body.data.discord_user.collectibles = {
      nameplate: { asset: "fixture/", label: "Fixture Plate", palette: "cobalt", sku_id: "123", expires_at: null },
    };
    const fetchImage = mockImageFetch();

    const { svg } = await renderCard(body, {
      optimized: false,
      hideActivity: "true",
      hideNameplate: "true",
      hideClan: "true",
    });

    expect(svg).toMatch(/^<svg[^>]+height="80"/);
    expect(svg).not.toContain("Fixture Game");
    expect(svg).not.toContain("User Nameplate");
    expect(svg).not.toContain("background:linear-gradient(90deg");
    expect(fetchImage).toHaveBeenCalledTimes(1);
  });

  it("embeds the static nameplate PNG in the header and its reflection", async () => {
    const body = structuredClone(presenceFixture);
    body.data.discord_user.collectibles = { nameplate };
    const fetchImage = mockImageFetch();

    const { svg } = await renderCard(body, { optimized: false });

    const asset = `data:image/png;base64,${(await png).toString("base64")}`;
    expect(svg).toContain(`src="${asset}" alt="User Nameplate"`);
    expect(svg.split(`src="${asset}"`)).toHaveLength(3);
    expect(fetchImage.mock.calls.map(([url]) => url)).toContain(nameplateUrl);
  });

  it("keeps the nameplate tint but omits its image when the static nameplate is unavailable", async () => {
    const body = structuredClone(presenceFixture);
    body.data.discord_user.collectibles = { nameplate };
    const fetchImage = mockImageFetch(nameplateUrl);

    const { svg } = await renderCard(body, { optimized: false });

    expect(svg).toContain("background:linear-gradient(90deg");
    expect(svg).not.toContain("User Nameplate");
    expect(svg).not.toContain('alt=""');
    expect(fetchImage.mock.calls.map(([url]) => url)).toContain(nameplateUrl);
  });

  it("schedules one conversion across cold renders and reuses its cached WebP", async () => {
    const body = structuredClone(presenceFixture);
    body.data.discord_user.collectibles = { nameplate };
    const pngBytes = await png;
    const webp = await sharp(pngBytes).webp().toBuffer();
    const waitUntil = vi.fn<(task: Promise<void>) => void>();
    vi.mocked(getCloudflareContext).mockReturnValue({ env: {}, ctx: { waitUntil } } as ReturnType<
      typeof getCloudflareContext
    >);
    vi.stubEnv("NAMEPLATE_GITHUB_TOKEN", "test-token");
    vi.spyOn(redis, "hgetBuffer").mockResolvedValueOnce(null).mockResolvedValueOnce(null).mockResolvedValueOnce(webp);
    const claim = vi.spyOn(redis, "setIfAbsent").mockResolvedValueOnce("OK").mockResolvedValueOnce(null);
    const fetchImage = mockImageFetch();

    const params = { optimized: false, animatedNameplate: "true" };
    const first = await renderCard(body, params);
    const second = await renderCard(body, params);
    await Promise.all(waitUntil.mock.calls.map(([task]) => task));
    const cached = await renderCard(body, params);

    expect(first.nameplateCache).toBe("MISS");
    expect(second.nameplateCache).toBe("MISS");
    expect(first.svg).toContain(`src="data:image/png;base64,${pngBytes.toString("base64")}" alt="User Nameplate"`);
    expect(cached.nameplateCache).toBe("HIT");
    expect(cached.svg.split(`src="data:image/webp;base64,${webp.toString("base64")}"`)).toHaveLength(3);
    expect(claim).toHaveBeenCalledTimes(2);
    expect(fetchImage.mock.calls.map(([url]) => url).filter(url => url.endsWith("/dispatches"))).toHaveLength(1);
  });

  it("uses placeholder artwork if Spotify's album image is unavailable", async () => {
    const body = structuredClone(presenceFixture);
    body.data.activities = [];
    body.data.listening_to_spotify = true;
    const fetchImage = mockImageFetch("https://example.com/album.png");

    const { svg } = await renderCard(body, { optimized: false, hideProfile: "true" });

    expect(svg).toMatch(/src="data:image\/webp;base64,[^"]+" alt="Spotify Album Art"[^>]+filter:invert\(100\)/);
    expect(fetchImage.mock.calls.map(([url]) => url)).toEqual([
      "https://example.com/album.png",
      "https://lanyard.kyrie25.dev/assets/unknown.png",
    ]);
  });
});
