import { describe, expect, it } from "bun:test"
import fc from "fast-check"
import {
  classifyRuntimeReadiness,
  planLocalAuthority,
  runtimeProvesWorkspaceEndpoint,
  type LocalAuthorityPlanInput,
} from "./local-authority-plan.ts"

function input(
  overrides: Partial<LocalAuthorityPlanInput> = {}
): LocalAuthorityPlanInput {
  return {
    operation: "setup",
    desired: {
      workspaceId: "workspace-a",
      workspacePath: "/tmp/workspace-a",
      host: "127.0.0.1",
      port: 7480,
      background: true,
      noLaunch: false,
      changesDurableState: false,
    },
    runtime: {
      processAlive: true,
      endpointVerified: true,
      workspaceId: "workspace-a",
      workspacePath: "/tmp/workspace-a",
      host: "127.0.0.1",
      port: 7480,
    },
    service: {
      platform: "systemd",
      state: "running",
      installed: true,
      startsAtLogin: true,
    },
    lock: { state: "owned", exactOwnership: true },
    journal: { state: "none" },
    ...overrides,
  }
}

describe("local authority transition plan", () => {
  it.each([
    {
      name: "foreign lock",
      overrides: {
        lock: { state: "foreign", exactOwnership: false } as const,
      },
      code: "LOCK_NOT_OWNED",
    },
    {
      name: "recoverable journal",
      overrides: { journal: { state: "recoverable" } as const },
      code: "ACTIVATION_RECOVERY_REQUIRED",
    },
    {
      name: "blocked journal",
      overrides: { journal: { state: "blocked" } as const },
      code: "ACTIVATION_RECOVERY_REQUIRED",
    },
    {
      name: "unknown installed service during a durable change",
      overrides: {
        desired: { ...input().desired, changesDurableState: true },
        service: {
          ...input().service,
          state: "unknown" as const,
        },
      },
      code: "SERVICE_STATE_UNKNOWN",
    },
  ])("refuses $name before selecting an action", ({ overrides, code }) => {
    expect(planLocalAuthority(input(overrides))).toMatchObject({
      action: "refuse",
      code,
    })
  })

  it.each([
    {
      name: "missing listener and lease",
      runtime: null,
      endpointState: "unreachable" as const,
      worktableWithoutLiveLease: false,
      expected: { action: "retry", reason: "pending" },
    },
    {
      name: "responsive Worktable without a live lease",
      runtime: null,
      endpointState: "unreachable" as const,
      worktableWithoutLiveLease: true,
      expected: { action: "reject", reason: "unproven-endpoint" },
    },
    {
      name: "temporarily unreachable compatible runtime",
      runtime: { ...input().runtime!, endpointVerified: false },
      endpointState: "unreachable" as const,
      worktableWithoutLiveLease: false,
      expected: { action: "retry", reason: "unreachable" },
    },
    {
      name: "responsive runtime rejecting the private proof",
      runtime: { ...input().runtime!, endpointVerified: false },
      endpointState: "rejected" as const,
      worktableWithoutLiveLease: false,
      expected: { action: "reject", reason: "proof-rejected" },
    },
    {
      name: "exact authenticated runtime",
      runtime: input().runtime!,
      endpointState: "verified" as const,
      worktableWithoutLiveLease: false,
      expected: { action: "ready" },
    },
    {
      name: "unreachable runtime for a different destination",
      runtime: {
        ...input().runtime!,
        endpointVerified: false,
        workspaceId: "workspace-b",
      },
      endpointState: "unreachable" as const,
      worktableWithoutLiveLease: false,
      expected: { action: "reject", reason: "destination-conflict" },
    },
  ])(
    "classifies $name during authenticated readiness",
    ({ expected, ...observation }) => {
      expect(classifyRuntimeReadiness(observation, input().desired)).toEqual(
        expected
      )
    }
  )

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
