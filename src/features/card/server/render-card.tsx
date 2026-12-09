import { parseCardParameters } from "@/features/card/config/schema";
import type { CardParameters } from "@/features/card/config/schema";
import { normalizeCardData } from "@/features/card/domain/model";
import CardSvg from "@/features/card/render/CardSvg";
import { loadCardAssets } from "@/features/card/server/load-assets";
import type { LanyardTypes } from "@/types/lanyard";
import { getFlags } from "@/utils/helpers";

type RenderToStaticMarkup = typeof import("react-dom/server").renderToStaticMarkup;

const renderToStaticMarkupPromise: Promise<RenderToStaticMarkup> = import("react-dom/server").then(
  module => module.renderToStaticMarkup,
);

export async function renderCard(body: LanyardTypes.Root, params: CardParameters) {
  const config = parseCardParameters(params, body.data);
  const normalized = normalizeCardData(body, config);
  const { nameplateCache, ...assets } = await loadCardAssets(normalized, config);
  const flags = getFlags(normalized.data.discord_user.public_flags);

  if (normalized.hasNitroIndicators || assets.banner) {
    flags.push("Nitro");
  }

  const renderToStaticMarkup = await renderToStaticMarkupPromise;
  return {
    svg: renderToStaticMarkup(<CardSvg context={{ ...normalized, config, assets, flags }} />),
    nameplateCache,
  };
}
