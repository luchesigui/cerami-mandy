import { describe, expect, it } from "vitest"

import { clientIp } from "@lib/client-ip"

const from = (headers: Record<string, string>) =>
  clientIp(new Request("https://shop.example.test", { headers }))

describe("clientIp", () => {
  it("prefers x-real-ip", () => {
    expect(
      from({ "x-real-ip": "192.0.2.7", "x-forwarded-for": "192.0.2.9" })
    ).toBe("192.0.2.7")
  })

  it("falls back to the first forwarded address", () => {
    expect(from({ "x-forwarded-for": " 192.0.2.9 , 198.51.100.1" })).toBe(
      "192.0.2.9"
    )
  })

  it.each([
    "2001:db8:1:2::1",
    "2001:0DB8:0001:0002:ffff:eeee:dddd:cccc",
    "2001:db8:1:2:0:0:192.0.2.1",
  ])("counts %s as its /64 network", (address) => {
    expect(from({ "x-real-ip": address })).toBe("2001:db8:1:2::/64")
  })

  it("keeps different /64 networks apart", () => {
    expect(from({ "x-real-ip": "2001:db8:1:3::1" })).toBe("2001:db8:1:3::/64")
    expect(from({ "x-real-ip": "::1" })).toBe("0:0:0:0::/64")
  })

  it.each(["::ffff:192.0.2.5", "::FFFF:c000:205", "0:0:0:0:0:ffff:c000:0205"])(
    "counts the IPv4-mapped %s as IPv4",
    (address) => {
      expect(from({ "x-real-ip": address })).toBe("192.0.2.5")
    }
  )

  it("gives requests without a usable address one shared key", () => {
    expect(from({})).toBe("unknown")
    expect(from({ "x-real-ip": "not an address" })).toBe("unknown")
    expect(from({ "x-forwarded-for": "" })).toBe("unknown")
  })
})
