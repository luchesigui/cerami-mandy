// Only used to resolve relative paths; the origin itself never reaches the result.
const BASE = "http://internal.invalid"

// Keeps a redirect that comes from the URL on this site.
export function safeRedirect(
  value: string | null | undefined,
  fallback = "/conta"
): string {
  if (!value || value[0] !== "/" || value[1] === "/") return fallback
  // Checked on the raw value: URL parsing drops tabs and line breaks.
  if (/[\u0000-\u001f\u007f\\]/.test(value)) return fallback

  const url = new URL(value, BASE)
  // Dot segments can resolve to a path that starts with "//".
  if (url.origin !== BASE || url.pathname.startsWith("//")) return fallback
  return url.pathname + url.search + url.hash
}
