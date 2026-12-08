import { describe, expect, it } from "vitest";

import { clientKey, prefixKey } from "../src/client-address.ts";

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

  it("groups keys by network prefix: IPv6 /48, IPv4 /24", () => {
    const a = clientKey("2001:db8:abcd:12::1") as string;
    const b = clientKey("2001:db8:abcd:ffff::1") as string;
    expect(a).not.toBe(b);
    expect(prefixKey(a)).toBe("2001:db8:abcd::/48");
    expect(prefixKey(b)).toBe(prefixKey(a));
    expect(prefixKey(clientKey("2001:db8:abce::1") as string)).not.toBe(prefixKey(a));
    expect(prefixKey("198.51.100.7")).toBe("198.51.100.0/24");
    expect(prefixKey("198.51.100.200")).toBe(prefixKey("198.51.100.7"));
    expect(prefixKey("198.51.101.7")).not.toBe(prefixKey("198.51.100.7"));
  });
});
