package vn.tramsac.billing;

import jakarta.servlet.http.HttpServletRequest;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

@RestController
class BillingController {
  private final BillingService service;
  private final PaymentEvidenceService evidence;
  private final OperatorAuthorization authorization;
  private final String internal;
  private final WalletService wallet;

  BillingController(
      BillingService service,
      PaymentEvidenceService evidence,
      OperatorAuthorization authorization,
      WalletService wallet,
      @Value("${internal.key}") String key) {
    this.wallet = wallet;
    if (key.isBlank()) throw new IllegalStateException("INTERNAL_KEY is required");
    this.service = service;
    this.evidence = evidence;
    this.authorization = authorization;
    this.internal = key;
  }

  private void internal(HttpServletRequest req) {
    String key = req.getHeader("X-Internal-Key");
    if (key == null
        || !MessageDigest.isEqual(
            internal.getBytes(StandardCharsets.UTF_8), key.getBytes(StandardCharsets.UTF_8)))
      throw new Api.Error(401, "INTERNAL_AUTH_REQUIRED", "Thiếu xác thực nội bộ");
  }

  private String actor(HttpServletRequest req, boolean customerOnly) {
    internal(req);
    String account = req.getHeader("X-Account-Id"), role = req.getHeader("X-Role");
    if (account == null || account.isBlank() || role == null)
      throw new Api.Error(401, "SESSION_REQUIRED", "Cần đăng nhập");
    if (customerOnly && !"CUSTOMER".equalsIgnoreCase(role))
      throw new Api.Error(403, "ACCESS_DENIED", "Không đủ quyền");
    return account;
  }

  @GetMapping("/api/v1/wallet/notifications")
  Map<String,Object> walletNotifications(HttpServletRequest req) {
    return wallet.notifications(actor(req,true));
  }

  @PostMapping("/api/v1/wallet/notifications/{id}/read")
  Map<String,Object> readWalletNotification(HttpServletRequest req,@PathVariable String id) {
    return wallet.markRead(actor(req,true),id);
  }

  @PostMapping("/api/v1/wallet/notifications/read-all")
  Map<String,Object> readAllWalletNotifications(HttpServletRequest req) {
    return wallet.markRead(actor(req,true),null);
  }

  @PostMapping("/api/v1/wallet/notifications/clear")
  Map<String,Object> clearWalletNotifications(HttpServletRequest req,@RequestBody(required=false) Map<String,Object> body) {
    boolean all=body!=null && Boolean.TRUE.equals(body.get("all"));
    return wallet.clearNotifications(actor(req,true),all);
  }

  @PostMapping("/api/v1/wallet/notifications/{id}/delete")
  Map<String,Object> deleteWalletNotification(HttpServletRequest req,@PathVariable String id) {
    return wallet.deleteNotification(actor(req,true),id);
  }

  @GetMapping("/internal/v1/wallet/debt")
  Map<String,Object> debt(HttpServletRequest req) {
    return Map.of("blocked",!wallet.debts(actor(req,true)).isEmpty());
  }

  @PostMapping("/api/v1/wallet/security")
  Map<String,Object> configure(HttpServletRequest req,@RequestBody Map<String,Object> body) {
    return wallet.configure(actor(req,true),body);
  }

  @PostMapping("/api/v1/wallet/refunds")
  Map<String,Object> refund(HttpServletRequest req,@RequestHeader("Idempotency-Key") String key,@RequestBody Map<String,Object> body) {
    return wallet.refund(actor(req,true),key,body);
  }

  private String admin(HttpServletRequest req) {
    String id=actor(req,false);
    if(!"ADMIN".equals(req.getHeader("X-Role"))) throw new Api.Error(403,"ACCESS_DENIED","Chỉ quản trị viên.");
    return id;
  }

  @GetMapping("/api/v1/admin/wallets")
  Map<String,Object> wallets(HttpServletRequest req) {
    admin(req);
    return wallet.admin();
  }

  @PostMapping("/api/v1/admin/wallets/{action:status|reminders}")
  Map<String,Object> moderate(HttpServletRequest req,@PathVariable String action,@RequestBody Map<String,Object> body) {
    return wallet.moderate(admin(req),body,action.equals("reminders"));
  }

  @GetMapping("/api/v1/wallet")
  Map<String,Object> wallet(HttpServletRequest req) {
    return wallet.view(actor(req,true));
  }

  @PostMapping("/api/v1/wallet/topups")
  Map<String,Object> topup(HttpServletRequest req, @RequestHeader("Idempotency-Key") String key,
      @RequestBody Map<String,Object> body) {
    return wallet.topup(actor(req,true),key,body);
  }

  @PostMapping("/api/v1/wallet/pay-all")
  Map<String,Object> payAll(HttpServletRequest req,@RequestBody Map<String,Object> body) {
    return wallet.payAll(actor(req,true),String.valueOf(body.get("debtToken")),String.valueOf(body.get("pin")));
  }

  @PostMapping("/api/v1/wallet/pay/{id}")
  Map<String,Object> walletPayment(HttpServletRequest req,@PathVariable String id,@RequestBody Map<String,Object> body) {
    return wallet.pay(actor(req,true),id,String.valueOf(body.get("pin")));
  }

  @GetMapping("/health")
  Map<String, Object> health() {
    return Map.of("status", "ok", "service", "billing");
  }

  @PutMapping("/internal/v1/invoices/by-session/{id}")
  ResponseEntity<?> finalizeSession(
      @PathVariable String id, @RequestBody Map<String, Object> body, HttpServletRequest req) {
    internal(req);
    return service.finalizeSession(id, body).response();
  }

  @GetMapping("/internal/v1/billing/by-session/{id}")
  Map<String, Object> bySession(
      @PathVariable String id,
      @RequestParam String bookingId,
      @RequestParam String stationId,
      HttpServletRequest req) {
    String account = actor(req, false);
    String role = req.getHeader("X-Role");
    if (!Set.of("CUSTOMER", "MANAGER", "OPERATOR").contains(role.toUpperCase(Locale.ROOT)))
      throw new Api.Error(403, "ACCESS_DENIED", "Không đủ quyền");
    var invoice = service.bySession(id);
    if (invoice == null) {
      var out = new HashMap<String, Object>();
      out.put("invoice", null);
      return out;
    }
    if (!bookingId.equals(invoice.get("bookingId"))
        || !stationId.equals(invoice.get("stationId"))
        || ("CUSTOMER".equalsIgnoreCase(role) && !account.equals(invoice.get("customerId"))))
      throw Api.absent();
    if (!"CUSTOMER".equalsIgnoreCase(role))
      authorization.check(
          authorization.actor(req), (String) invoice.get("stationId"), "READ_BILLING");
    return Map.of(
        "invoice", invoice, "paymentAttempts", service.attempts((String) invoice.get("invoiceId")));
  }

  @GetMapping("/api/v1/sessions/{id}/invoice")
  Map<String, Object> customerInvoice(@PathVariable String id, HttpServletRequest req) {
    String account = actor(req, true);
    var invoice = service.bySession(id);
    if (invoice == null) return Map.of("invoiceState", "PENDING_CREATION");
    if (!account.equals(invoice.get("customerId"))) throw Api.absent();
    return Map.of("invoiceState", "AVAILABLE", "invoice", invoice);
  }

  @PostMapping("/internal/v1/billing/booking-ratings")
  Map<String,Object> bookingRatings(HttpServletRequest req, @RequestBody List<String> ids) {
    return Map.of("items", service.bookingRatings(actor(req,true), ids));
  }

  @PostMapping("/api/v1/invoices/{id}/rating")
  Map<String,Object> rate(@PathVariable String id, @RequestBody Map<String,Object> body, HttpServletRequest req) {
    return service.rate(actor(req,true), id, body);
  }

  @GetMapping("/api/v1/operator/ratings")
  Map<String,Object> ratings(HttpServletRequest req) {
    var user = authorization.actor(req);
    return Map.of("items", service.ratings("ADMIN".equals(user.role()) ? null : authorization.stations(user)));
  }

  @PostMapping("/api/v1/invoices/{id}/payment-attempts")
  ResponseEntity<?> pay(
      @PathVariable String id,
      @RequestHeader("Idempotency-Key") String key,
      @RequestBody(required = false) Map<String, Object> body,
      HttpServletRequest req) {
    String account = actor(req, true);
    return service
        .newAttempt(
            id,
            account,
            key,
            service.canonical(body == null ? Map.of() : body),
            req.getHeader("X-Correlation-Id"))
        .response();
  }

  @GetMapping("/api/v1/invoices/{id}/payment-attempts")
  Map<String, Object> attempts(@PathVariable String id, HttpServletRequest req) {
    String account = actor(req, true);
    service.owner(id, account);
    return Map.of("paymentAttempts", service.attempts(id));
  }

  @PostMapping("/internal/v1/payment-results")
  ResponseEntity<?> proof(@RequestBody String raw, HttpServletRequest req) {
    return evidence
        .apply(
            req.getHeader("X-Source-Id"),
            req.getHeader("X-Sent-At"),
            req.getHeader("X-Signature"),
            "POST",
            req.getRequestURI(),
            raw)
        .response();
  }
}
