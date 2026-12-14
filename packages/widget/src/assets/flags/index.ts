/**
 * Region marks for the Trust picker's rules choice, vendored unchanged from
 * Wikimedia Commons (public domain; sources and basis: `licenses/assets.json`),
 * never hotlinked.
 */
import euSvg from "./eu.svg?no-inline";
import sgSvg from "./sg.svg?no-inline";
import usSvg from "./us.svg?no-inline";
// UK and UAE: the Preferences picker's flag-icons 7.6.0 squares (MIT,
// `licenses/assets.json`), already vendored; no second copy.
import gbSvg from "../countries/gb.svg?no-inline";
import aeSvg from "../countries/ae.svg?no-inline";

export const RULES_FLAGS = { eu: euSvg, us: usSvg, sg: sgSvg, gb: gbSvg, ae: aeSvg } as const;
