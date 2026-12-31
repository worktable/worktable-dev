import type { AnalyticsFailureReason } from "@worktable/types/analytics"

/** Keep the original client-facing message separate from the fixed analytics category. */
export class OperationFailure extends Error {
  readonly reason: AnalyticsFailureReason
  constructor(reason: AnalyticsFailureReason, message: string) {
    super(message)
    this.reason = reason
  }
}
