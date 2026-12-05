import { describe, expect, it } from "vitest";

import { clientKey } from "../src/client-address.ts";

describe("client rate-limit key", () => {
  it("keys IPv4 (and IPv4-mapped IPv6) on the address", () => {
    expect(clientKey("203.0.113.9")).toBe("203.0.113.9");
    expect(clientKey("::ffff:203.0.113.9")).toBe("203.0.113.9");
    expect(clientKey("::ffff:cb00:7109")).toBe("203.0.113.9");
  });

  it("keys IPv6 on its /64, whatever the spelling", () => {
    const key = "2001:db8:abcd:12::/64";
    expect(clientKey("2001:db8:abcd:12::1")).toBe(key);
    expect(clientKey("2001:0db8:abcd:0012:ffff:ffff:ffff:ffff")).toBe(key);
    expect(clientKey("[2001:DB8:ABCD:12:1:2:3:4]")).toBe(key);
    expect(clientKey("2001:db8:abcd:12:0:0:1.2.3.4")).toBe(key);
    expect(clientKey("fe80::1%eth0")).toBe("fe80:0:0:0::/64");
    expect(clientKey("2001:db8:abcd:13::1")).not.toBe(key);
  });

  it("refuses anything that is not an IP address", () => {
    for (const value of ["", "unknown", "1.2.3", "2001:db8::1::2", "999.1.1.1", "x::y"]) {
      expect(clientKey(value)).toBeNull();
    }
  });
});
