import { randomUUID } from "node:crypto";

export function paymentProof(attemptId, input, outcome, now) {
  return {
    eventId: randomUUID(),
    attemptId,
    invoiceId: input.invoiceId,
    paymentRef: randomUUID(),
    amountVnd: input.amountVnd,
    currency: "VND",
    outcome,
    occurredAt: new Date(now).toISOString(),
  };
}
