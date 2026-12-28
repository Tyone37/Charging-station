package vn.tramsac.billing;

import jakarta.servlet.http.HttpServletRequest;
import java.util.*;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

@RestController
class ReconciliationController {
  private final OperatorAuthorization auth;
  private final ReconciliationService service;

  ReconciliationController(OperatorAuthorization auth, ReconciliationService service) {
    this.auth = auth;
    this.service = service;
  }

  @PostMapping("/api/v1/operator/payment-attempts/{id}/evidence/refresh")
  ResponseEntity<?> refresh(
      @PathVariable String id,
      @RequestHeader("Idempotency-Key") String key,
      @RequestBody Map<String, Object> body,
      HttpServletRequest req) {
    if (id.isBlank() || id.length() > 64) throw Api.invalid();
    var actor = auth.actor(req);
    try {
      return service.refresh(actor, id, key, body).response();
    } catch (Api.Error e) {
      service.recordFailure(actor, id, "PAYMENT_EVIDENCE_REFRESH", e.code);
      throw e;
    }
  }

  @PostMapping("/api/v1/operator/payment-attempts/{id}/reconcile")
  ResponseEntity<?> reconcile(
      @PathVariable String id,
      @RequestHeader("Idempotency-Key") String key,
      @RequestBody Map<String, Object> body,
      HttpServletRequest req) {
    if (id.isBlank() || id.length() > 64) throw Api.invalid();
    var actor = auth.actor(req);
    try {
      return service.reconcile(actor, id, key, body).response();
    } catch (Api.Error e) {
      service.recordFailure(actor, id, "PAYMENT_RECONCILE", e.code);
      throw e;
    }
  }
}
