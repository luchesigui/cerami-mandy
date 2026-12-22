const ENTITIES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
}

// The private field keeps plain strings from type-checking as safe markup, and
// only the type is exported, so `html` is the only way to make one.
class SafeHtml {
  private readonly markup: string

  constructor(markup: string) {
    this.markup = markup
  }

  toString() {
    return this.markup
  }
}

export type { SafeHtml }

function render(value: unknown): string {
  if (value instanceof SafeHtml) return value.toString()
  if (Array.isArray(value)) return value.map(render).join("")
  if (value === null || value === undefined || value === false) return ""
  return String(value).replace(/[&<>"']/g, (char) => ENTITIES[char])
}

export function html(
  strings: TemplateStringsArray,
  ...values: unknown[]
): SafeHtml {
  return new SafeHtml(
    strings.reduce((out, part, i) => out + render(values[i - 1]) + part)
  )
}
