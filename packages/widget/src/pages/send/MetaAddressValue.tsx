/**
 * A stealth meta-address on screen: abbreviated, with a copy icon that puts the
 * full `st:eth:0x...` on the clipboard so the sender can check it against what
 * the recipient sent.
 */

import { AddressValue } from "../../components/AddressValue.js";

export function MetaAddressValue({ encoded }: { encoded: string }) {
  return (
    <AddressValue
      value={encoded}
      label="Stealth address"
      copyLabel="Copy full Stealth address"
      copied="Meta-address copied"
      boxed
    />
  );
}
