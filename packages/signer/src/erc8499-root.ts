import { extract } from "@noble/hashes/hkdf.js";
import { sha512 } from "@noble/hashes/sha2.js";
import { utf8ToBytes } from "@noble/hashes/utils.js";
import { mnemonicToSeedSync, validateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english";

const ROOT_SALT = utf8ToBytes("HBKD/v1");
const ENGLISH_WORDS = new Set(wordlist);

function resolveEnglishWord(word: string): string {
  if (ENGLISH_WORDS.has(word)) return word;
  const matches = wordlist.filter((candidate) => candidate.startsWith(word));
  if (matches.length === 1) return matches[0]!;
  throw new Error("Invalid English BIP-39 mnemonic");
}

/**
 * Derive the ERC-8499 draft root from an English BIP-39 phrase. The passphrase
 * follows BIP-39 NFKD and retains case and whitespace. The caller owns the
 * returned secret and should zero it once finished.
 *
 * This internal primitive has no stealth identity mapping or backup format.
 * @see https://github.com/ethereum/ERCs/blob/5e3b94f9487900962002d7daa7b3310e799a78e3/ERCS/erc-8499.md
 */
export function deriveErc8499Root(phrase: string, passphrase = ""): Uint8Array {
  if (typeof phrase !== "string" || phrase.trim() === "") {
    throw new Error("Invalid English BIP-39 mnemonic");
  }
  if (typeof passphrase !== "string") {
    throw new Error("Invalid BIP-39 passphrase");
  }

  const mnemonic = phrase
    .normalize("NFKD")
    .trim()
    .toLowerCase()
    .split(/\s+/u)
    .map(resolveEnglishWord)
    .join(" ");
  if (!validateMnemonic(mnemonic, wordlist)) {
    throw new Error("Invalid English BIP-39 mnemonic");
  }

  const seed = mnemonicToSeedSync(mnemonic, passphrase);
  try {
    return extract(sha512, seed, ROOT_SALT);
  } finally {
    seed.fill(0);
  }
}
