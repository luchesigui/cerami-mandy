import { isIP } from "node:net"

// One bucket for requests without a usable address.
const UNKNOWN = "unknown"

// The eight 16-bit groups of a valid IPv6 address.
function ipv6Groups(address: string) {
  const parse = (part: string) =>
    part
      ? part.split(":").flatMap((group) => {
          if (!group.includes(".")) return [parseInt(group, 16)]
          const [a, b, c, d] = group.split(".").map(Number)
          return [a * 256 + b, c * 256 + d]
        })
      : []
  const [head, tail] = address.split("::")
  const start = parse(head)
  if (tail === undefined) return start
  const end = parse(tail)
  const zeros = Array<number>(8 - start.length - end.length).fill(0)
  return [...start, ...zeros, ...end]
}

// The address a request is counted by. Vercel sets both headers itself.
export function clientIp(req: Request): string {
  const address = (
    req.headers.get("x-real-ip") ||
    req.headers.get("x-forwarded-for")?.split(",")[0] ||
    ""
  )
    .trim()
    .split("%")[0]

  if (isIP(address) === 4) return address
  if (isIP(address) !== 6) return UNKNOWN

  const groups = ipv6Groups(address)
  const mapped =
    groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff
  if (mapped) {
    const [high, low] = groups.slice(6)
    return [high >> 8, high & 0xff, low >> 8, low & 0xff].join(".")
  }
  // One customer usually holds a whole /64.
  return `${groups
    .slice(0, 4)
    .map((group) => group.toString(16))
    .join(":")}::/64`
}
