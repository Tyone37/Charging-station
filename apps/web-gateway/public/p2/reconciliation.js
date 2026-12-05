import { ui, enc } from "./common.js";
export function reconcileAttempt(context, invoice, attempt, done) {
  const u = ui(context);
  u.dialog(
    "Đối soát thanh toán",
    u.note(
      "Tra cứu kết quả đã ký của lần thanh toán này. Thao tác không thu tiền lại hoặc tạo lần thử mới.",
    ),
    u.details([
      ["Tổng phiếu", u.money(invoice.totalVnd)],
      ["Trạng thái lần thử", attempt.status],
    ]),
    u.form([u.reason()], "Tra cứu kết quả", async (f) => {
      const result = await u.post(
        `/operator/payment-attempts/${enc(attempt.attemptId)}/evidence/refresh`,
        {
          expectedInvoiceVersion: invoice.version,
          expectedAttemptVersion: attempt.version,
          reason: u.value(f, "reason"),
        },
      );
      if (
        !result.found ||
        !result.evidenceIds?.length ||
        !["SUCCEEDED", "FAILED"].includes(result.outcome)
      )
        return u.dialog(
          "Đang chờ kết quả thanh toán",
          u.note(
            "Nguồn chưa cung cấp kết quả cuối hợp lệ. Tiếp tục chờ; chưa mở lần thanh toán mới.",
          ),
          u.button("Quay lại giao dịch", done),
        );
      u.dialog(
        "Xác minh kết quả thanh toán",
        u.note(
          result.outcome === "SUCCEEDED"
            ? "Nguồn trả kết quả thành công đã ký. Hệ thống sẽ kiểm tra số tiền và thông tin phiếu trước khi ghi nhận."
            : "Nguồn trả kết quả thất bại cuối đã ký. Chỉ sau khi xác minh mới được thử thanh toán lại.",
        ),
        u.form(
          [
            u.select(
              "Chứng cứ từ nguồn",
              "evidenceId",
              result.evidenceIds.map((id) => [id, id]),
              result.evidenceIds[0],
            ),
            u.reason(),
          ],
          "Xác minh kết quả",
          async (form) => {
            await u.post(
              `/operator/payment-attempts/${enc(attempt.attemptId)}/reconcile`,
              {
                expectedInvoiceVersion: result.invoiceVersion,
                expectedAttemptVersion: result.attemptVersion,
                evidenceId: u.value(form, "evidenceId"),
                decision: result.outcome,
                reason: u.value(form, "reason"),
              },
            );
            await done();
          },
        ),
      );
    }),
  );
}
