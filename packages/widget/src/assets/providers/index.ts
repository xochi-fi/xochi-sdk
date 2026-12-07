/**
 * Official marks of the Trust row's catalog providers, vendored unchanged
 * (sources, dates and the owner's exception: `licenses/assets.json`), never
 * hotlinked. Xochi History uses Xochi's own mark.
 */
import chainalysisSvg from "./chainalysis.svg?no-inline";
import civicSvg from "./civic.svg?no-inline";
import coinbaseSvg from "./coinbase.svg?no-inline";
import humanPassportSvg from "./human-passport.svg?no-inline";
import humanityPng from "./humanity-protocol.png?no-inline";
import privadoIdSvg from "./privado-id.svg?no-inline";
import selfSvg from "./self.svg?no-inline";
import worldSvg from "./world.svg?no-inline";
import zkpassportSvg from "./zkpassport.svg?no-inline";
import xochiSvg from "../chains/xochi.svg?no-inline";
import type { ProviderLogoKey } from "./keys.js";

export const PROVIDER_LOGOS: Readonly<Record<ProviderLogoKey, string>> = {
  humanPassport: humanPassportSvg,
  zkpassport: zkpassportSvg,
  chainalysis: chainalysisSvg,
  coinbase: coinbaseSvg,
  world: worldSvg,
  privadoId: privadoIdSvg,
  civic: civicSvg,
  humanity: humanityPng,
  self: selfSvg,
  xochi: xochiSvg,
};
