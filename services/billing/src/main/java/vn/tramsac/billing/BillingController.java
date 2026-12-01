package vn.tramsac.billing;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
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
  private final ObjectMapper json;
  private final SourceAuth source;
  private final String internal;

  BillingController(
      BillingService service,
      ObjectMapper json,
      SourceAuth source,
      @Value("${internal.key}") String key) {
    if (key.isBlank()) throw new IllegalStateException("INTERNAL_KEY is required");
    this.service = service;
    this.json = json;
    this.source = source;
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

  @PostMapping("/api/v1/invoices/{id}/payment-attempts")
  ResponseEntity<?> pay(
      @PathVariable String id,
      @RequestHeader("Idempotency-Key") String key,
      @RequestBody(required = false) Map<String, Object> body,
      HttpServletRequest req) {
    String account = actor(req, true);
    return service
        .newAttempt(id, account, key, service.canonical(body == null ? Map.of() : body))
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
    source.verify(
        req.getHeader("X-Source-Id"),
        req.getHeader("X-Sent-At"),
        req.getHeader("X-Signature"),
        "POST",
        req.getRequestURI(),
        raw);
    try {
      return service
          .applyProof(json.readValue(raw, new TypeReference<Map<String, Object>>() {}))
          .response();
    } catch (com.fasterxml.jackson.core.JsonProcessingException e) {
      throw Api.invalid();
    }
  }
}
