import { describe, expect, it } from "bun:test"
import fc from "fast-check"
import { externalLinkProps, worktableLinkOrigins } from "./external-links"

const labelArb = fc.stringMatching(/^[a-z][a-z0-9]{0,12}$/)
const originArb = fc
  .record({
    protocol: fc.constantFrom("http", "https"),
    subdomain: labelArb,
    domain: labelArb,
    port: fc.option(fc.integer({ min: 1024, max: 65535 }), {
      nil: undefined,
    }),
  })
  .map(
    ({ protocol, subdomain, domain, port }) =>
      `${protocol}://${subdomain}.${domain}.test${port ? `:${port}` : ""}`
  )
const pathArb = fc
  .array(labelArb, { minLength: 1, maxLength: 4 })
  .map((segments) => `/${segments.join("/")}?view=full#decision`)
const relativeHrefArb = fc
  .tuple(
    fc.constantFrom("", "./", "../"),
    fc.array(labelArb, { minLength: 1, maxLength: 4 })
  )
  .map(([prefix, segments]) => `${prefix}${segments.join("/")}`)
const nonWebHrefArb = fc
  .tuple(
    fc.constantFrom("mailto", "tel", "sms", "ftp"),
    fc.stringMatching(/^[a-z0-9.+@-]{1,30}$/)
  )
  .map(([scheme, value]) => `${scheme}:${value}`)
const malformedHrefArb = fc
  .stringMatching(/^[a-z0-9]{0,30}$/)
  .map((value) => `https://[${value}`)

describe("external link targets", () => {
  it("classifies generated web destinations by normalized origin", () => {
    const distinctOriginsArb = fc
      .tuple(originArb, originArb, originArb)
      .filter(
        (origins) =>
          new Set(origins.map((origin) => new URL(origin).origin)).size === 3
      )

    fc.assert(
      fc.property(
        distinctOriginsArb,
        pathArb,
        ([pageOrigin, apiOrigin, externalOrigin], path) => {
          const generatedOrigins = worktableLinkOrigins(
            pageOrigin,
            `${apiOrigin}/api`
          )

          expect(
            externalLinkProps(new URL(path, pageOrigin).href, generatedOrigins)
          ).toEqual({})
          expect(
            externalLinkProps(new URL(path, apiOrigin).href, generatedOrigins)
          ).toEqual({})
          expect(
            externalLinkProps(
              new URL(path, externalOrigin).href,
              generatedOrigins
            )
          ).toEqual({
            target: "_blank",
            rel: "noopener noreferrer",
          })
        }
      )
    )
  })

  it("keeps generated relative, non-web, and malformed links native", () => {
    fc.assert(
      fc.property(
        originArb,
        relativeHrefArb,
        nonWebHrefArb,
        malformedHrefArb,
        (origin, relativeHref, nonWebHref, malformedHref) => {
          const generatedOrigins = worktableLinkOrigins(origin)

          expect(externalLinkProps(relativeHref, generatedOrigins)).toEqual({})
          expect(externalLinkProps(nonWebHref, generatedOrigins)).toEqual({})
          expect(externalLinkProps(malformedHref, generatedOrigins)).toEqual({})
        }
      )
    )
  })
})
