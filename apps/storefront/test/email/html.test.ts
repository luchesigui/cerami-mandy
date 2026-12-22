import { describe, expect, it } from "vitest"

import { html } from "@lib/email/html"

describe("html", () => {
  it("escapes interpolated strings", () => {
    const value = `<a href="x">'&'</a>`
    expect(html`<p>${value}</p>`.toString()).toBe(
      "<p>&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;</p>"
    )
  })

  it("keeps nested fragments as markup and escapes their values once", () => {
    const inner = html`<b>${"a & b"}</b>`
    expect(html`<p>${inner}</p>`.toString()).toBe("<p><b>a &amp; b</b></p>")
  })

  it("concatenates arrays, escaping any plain string in them", () => {
    const items = ["one", "two"].map((item) => html`<li>${item}</li>`)
    expect(html`<ul>${items}${["<i>"]}</ul>`.toString()).toBe(
      "<ul><li>one</li><li>two</li>&lt;i&gt;</ul>"
    )
  })

  it("renders null, undefined and false as nothing, and keeps zero", () => {
    expect(html`[${null}${undefined}${false}${0}]`.toString()).toBe("[0]")
  })

  it("does not treat a look-alike object as markup", () => {
    const lookalike = { toString: () => "<b>" }
    expect(html`${lookalike}`.toString()).toBe("&lt;b&gt;")
  })
})
