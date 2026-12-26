import PDFDocument from "pdfkit";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";

const fontRegular = fileURLToPath(
  new URL("../public/assets/fonts/be-vietnam-pro-regular.ttf", import.meta.url),
);
const fontBold = fileURLToPath(
  new URL("../public/assets/fonts/be-vietnam-pro-bold.ttf", import.meta.url),
);

function formatVnd(value) {
  try {
    return `${new Intl.NumberFormat("vi-VN").format(BigInt(value ?? "0"))} VND`;
  } catch {
    return "0 VND";
  }
}

function formatKwh(wh) {
  try {
    const n = BigInt(wh ?? "0");
    return `${n / 1000n},${String(n % 1000n).padStart(3, "0")} kWh`;
  } catch {
    return "0,000 kWh";
  }
}

function formatVnTime(iso) {
  if (!iso || !Number.isFinite(Date.parse(iso))) return "—";
  return new Intl.DateTimeFormat("vi-VN", {
    timeZone: "Asia/Ho_Chi_Minh",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).format(new Date(iso));
}

function statusText(status) {
  return (
    {
      PAID: "ĐÃ THANH TOÁN",
      UNPAID: "CHƯA THANH TOÁN",
      NO_PAYMENT_REQUIRED: "KHÔNG CẦN THANH TOÁN",
    }[status] || status || "—"
  );
}

export function generateInvoicePdfBuffer({ invoice, session, paymentAttempts = [] }) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: "A4",
      margin: 48,
      info: {
        Title: `Hóa đơn điện tử ${invoice.invoiceId}`,
        Author: "Hệ thống Trạm Sạc Xe Điện TrạmSạc",
        Subject: "Hóa đơn dịch vụ sạc xe điện",
      },
    });
    const chunks = [];
    doc.on("data", (c) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    const hasViFonts = existsSync(fontRegular) && existsSync(fontBold);
    const regular = hasViFonts ? "ViRegular" : "Helvetica";
    const bold = hasViFonts ? "ViBold" : "Helvetica-Bold";
    if (hasViFonts) {
      doc.registerFont("ViRegular", fontRegular);
      doc.registerFont("ViBold", fontBold);
    }

    const totalBig = BigInt(invoice.totalVnd ?? "0");
    const subtotalBig = (totalBig * 100n + 55n) / 110n;
    const vatBig = totalBig - subtotalBig;
    const verifyHash = createHash("sha256")
      .update(`${invoice.invoiceId}|${invoice.sessionId}|${invoice.totalVnd}|${invoice.finalizedAt}`)
      .digest("hex")
      .slice(0, 24)
      .toUpperCase();

    // Header banner
    doc.rect(48, 42, 499, 76).fill("#006d63");
    doc
      .fillColor("#ffffff")
      .font(bold)
      .fontSize(18)
      .text("TRẠMSẠC · HÓA ĐƠN ĐIỆN TỬ", 66, 56);
    doc
      .font(regular)
      .fontSize(9.5)
      .fillColor("#d6f5f0")
      .text("Bản thể hiện hóa đơn giá trị gia tăng dịch vụ sạc xe điện", 66, 82)
      .text("MST: 0318889999 · Ký hiệu: 1C26TTS · Hệ thống Trạm Sạc Quốc Gia", 66, 97);

    // Status pill on right
    const isPaid = invoice.status === "PAID" || invoice.status === "NO_PAYMENT_REQUIRED";
    doc
      .roundedRect(402, 58, 130, 26, 6)
      .fill(isPaid ? "#10b981" : "#f59e0b");
    doc
      .fillColor("#ffffff")
      .font(bold)
      .fontSize(9)
      .text(statusText(invoice.status), 402, 66, { width: 130, align: "center" });

    // Invoice metadata grid
    let y = 136;
    doc.fillColor("#0f172a").font(bold).fontSize(11).text("THÔNG TIN HÓA ĐƠN & PHIÊN SẠC", 48, y);
    y += 18;
    doc.moveTo(48, y).lineTo(547, y).strokeColor("#cbd5e1").lineWidth(1).stroke();
    y += 12;

    const metaRows = [
      ["Mã hóa đơn:", invoice.invoiceId],
      ["Mã phiên sạc:", invoice.sessionId],
      ["Khách hàng:", invoice.customerId || session?.customerId || "—"],
      ["Trạm sạc:", invoice.stationLabel || invoice.stationId || "—"],
      ["Cổng sạc:", invoice.portLabel || invoice.portId || "—"],
      ["Bắt đầu sạc:", formatVnTime(invoice.startedAt)],
      ["Kết thúc sạc:", formatVnTime(invoice.endedAt)],
      ["Thời điểm chốt số đo:", formatVnTime(invoice.finalizedAt)],
    ];

    for (const [k, v] of metaRows) {
      doc.font(bold).fontSize(9.5).fillColor("#475569").text(k, 48, y, { width: 150 });
      doc.font(regular).fontSize(9.5).fillColor("#0f172a").text(String(v), 205, y, { width: 340 });
      y = Math.max(y + 18,doc.y + 4);
    }

    // Line items table
    y += 12;
    doc.rect(48, y, 499, 26).fill("#f1f5f9");
    doc.fillColor("#0f172a").font(bold).fontSize(9.5);
    doc.text("Hạng mục dịch vụ", 58, y + 8, { width: 210 });
    doc.text("Sản lượng", 270, y + 8, { width: 85, align: "right" });
    doc.text("Đơn giá", 360, y + 8, { width: 85, align: "right" });
    doc.text("Thành tiền", 450, y + 8, { width: 87, align: "right" });
    y += 32;

    doc.font(regular).fontSize(9.5).fillColor("#0f172a");
    doc.text(
      `Dịch vụ sạc điện xe ô tô điện (${invoice.stationLabel || invoice.stationId})`,
      58,
      y,
      { width: 210 },
    );
    doc.text(formatKwh(invoice.energyWh), 270, y, { width: 85, align: "right" });
    doc.text(formatVnd(invoice.priceVndPerKwh), 360, y, { width: 85, align: "right" });
    doc.text(formatVnd(subtotalBig.toString()), 450, y, { width: 87, align: "right" });
    y += 34;

    doc.moveTo(48, y).lineTo(547, y).strokeColor("#e2e8f0").stroke();
    y += 12;

    // Totals box
    const totals = [
      ["Cộng tiền dịch vụ (chưa VAT):", formatVnd(subtotalBig.toString()), false],
      ["Thuế suất GTGT (10%):", formatVnd(vatBig.toString()), false],
      ["TỔNG TIỀN THANH TOÁN:", formatVnd(totalBig.toString()), true],
    ];
    for (const [label, val, isTotal] of totals) {
      if (isTotal) {
        doc.roundedRect(290, y - 4, 257, 28, 6).fill("#e6f7f5");
      }
      doc
        .font(isTotal ? bold : regular)
        .fontSize(isTotal ? 11 : 9.5)
        .fillColor(isTotal ? "#006d63" : "#334155")
        .text(label, 300, y + (isTotal ? 3 : 0), { width: 150 });
      doc
        .font(bold)
        .fontSize(isTotal ? 11.5 : 9.5)
        .fillColor(isTotal ? "#006d63" : "#0f172a")
        .text(val, 445, y + (isTotal ? 3 : 0), { width: 92, align: "right" });
      y += isTotal ? 36 : 20;
    }

    // Payment proof if available
    const succeeded = paymentAttempts.find((a) => a.status === "SUCCEEDED");
    if (succeeded) {
      y += 6;
      doc.roundedRect(48, y, 499, 48, 6).fillAndStroke("#f0fdf4", "#bbf7d0");
      doc.fillColor("#166534").font(bold).fontSize(9.5).text("CHỨNG TỪ THANH TOÁN ĐÃ XÁC MINH", 62, y + 10);
      doc
        .font(regular)
        .fontSize(9)
        .text(
          `Mã giao dịch: ${succeeded.attemptId} · Thời điểm xác minh: ${formatVnTime(succeeded.verifiedAt)}`,
          62,
          y + 26,
        );
      y += 62;
    }

    // Footer verification block
    const footerY = Math.max(y + 20, 690);
    doc.moveTo(48, footerY).lineTo(547, footerY).strokeColor("#cbd5e1").stroke();
    doc
      .font(bold)
      .fontSize(8.5)
      .fillColor("#475569")
      .text(`Mã xác thực điện tử (SHA-256): ${verifyHash}`, 48, footerY + 10);
    doc
      .font(regular)
      .fontSize(8.5)
      .fillColor("#64748b")
      .text(
        `Hóa đơn được tạo tự động bởi Hệ thống TrạmSạc vào lúc ${formatVnTime(new Date().toISOString())} (Giờ Việt Nam UTC+7).`,
        48,
        footerY + 24,
      );

    doc.end();
  });
}
