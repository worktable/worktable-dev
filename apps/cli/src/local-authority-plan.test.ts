import { describe, expect, it } from "bun:test"
import fc from "fast-check"
import { runtimeProvesWorkspaceEndpoint } from "./local-authority-plan.ts"

describe("local authority transition plan", () => {
  it("requires every workspace and endpoint proof field to match", () => {
    fc.assert(
      fc.property(
        fc.record({
          workspaceId: fc.uuid(),
          workspacePath: fc
            .array(fc.string({ minLength: 1, maxLength: 8 }), {
              minLength: 1,
              maxLength: 4,
            })
            .map((parts) => `/tmp/${parts.join("/")}`),
          host: fc.oneof(
            fc.constant("127.0.0.1"),
            fc.constant("localhost"),
            fc.ipV4()
          ),
          port: fc.integer({ min: 1, max: 65_535 }),
        }),
        (expected) => {
          const proof = {
            processAlive: true,
            endpointVerified: true,
            ...expected,
          }
          expect(runtimeProvesWorkspaceEndpoint(proof, expected)).toBe(true)
          expect(
            runtimeProvesWorkspaceEndpoint(
              { ...proof, processAlive: false },
              expected
            )
          ).toBe(false)
          expect(
            runtimeProvesWorkspaceEndpoint(
              { ...proof, endpointVerified: false },
              expected
            )
          ).toBe(false)
          expect(
            runtimeProvesWorkspaceEndpoint(
              { ...proof, workspaceId: `${proof.workspaceId}-foreign` },
              expected
            )
          ).toBe(false)
          expect(
            runtimeProvesWorkspaceEndpoint(
              { ...proof, workspacePath: `${proof.workspacePath}-foreign` },
              expected
            )
          ).toBe(false)
          expect(
            runtimeProvesWorkspaceEndpoint(
              {
                ...proof,
                port: proof.port === 65_535 ? 65_534 : proof.port + 1,
              },
              expected
            )
          ).toBe(false)
        }
      )
    )
  })
})
