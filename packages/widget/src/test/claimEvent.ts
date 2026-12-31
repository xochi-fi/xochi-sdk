import { ENTRYPOINT_V08_ADDRESS } from "@xochi/signer";
import {
  encodeAbiParameters,
  encodeEventTopics,
  parseAbiParameters,
  zeroAddress,
  type Hex,
} from "viem";
import { entryPoint08Abi } from "viem/account-abstraction";

export function claimEvent(userOpHash: Hex, success = true) {
  return {
    address: ENTRYPOINT_V08_ADDRESS,
    topics: encodeEventTopics({
      abi: entryPoint08Abi,
      eventName: "UserOperationEvent",
      args: { userOpHash, sender: zeroAddress, paymaster: zeroAddress },
    }),
    data: encodeAbiParameters(parseAbiParameters("uint256, bool, uint256, uint256"), [
      0n,
      success,
      1n,
      1n,
    ]),
  };
}
