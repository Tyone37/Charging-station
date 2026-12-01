package vn.tramsac.registry;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.web.bind.annotation.*;

@RestController
class RegistryController {
  private final RegistryStore store;
  private final String internal;
  private final Map<String, String> keys;

  RegistryController(
      RegistryStore store,
      @Value("${internal.key}") String internal,
      @Value("${registry.identity-key:}") String identity,
      @Value("${registry.operations-key:}") String operations,
      @Value("${registry.billing-key:}") String billing) {
    if (internal.isBlank()) throw new IllegalStateException("INTERNAL_KEY is required");
    this.store = store;
    this.internal = internal;
    this.keys = Map.of("identity", identity, "operations", operations, "billing", billing);
  }

  private static boolean same(String a, String b) {
    return b != null
        && MessageDigest.isEqual(
            a.getBytes(StandardCharsets.UTF_8), b.getBytes(StandardCharsets.UTF_8));
  }

  private void auth(String name, String key, boolean write) {
    String expected = write ? keys.getOrDefault(name, "") : "";
    if (expected.isBlank()) expected = internal;
    if (!same(expected, key)) throw new Unauthorized();
  }

  @GetMapping("/health")
  Map<String, Object> health() {
    return Map.of("status", "ok", "service", "registry");
  }

  @PutMapping("/internal/v1/registry/services/{name}/instances/{id}")
  Map<String, Object> put(
      @PathVariable String name,
      @PathVariable String id,
      @RequestBody Map<String, Object> body,
      @RequestHeader(value = "X-Internal-Key", required = false) String key) {
    auth(name, key, true);
    if (!(body.get("baseUrl") instanceof String base)) throw new IllegalArgumentException();
    store.put(name, id, base);
    return Map.of("registered", true, "instanceId", id);
  }

  @GetMapping("/internal/v1/registry/services/{name}/instances")
  Map<String, Object> get(
      @PathVariable String name,
      @RequestHeader(value = "X-Internal-Key", required = false) String key) {
    auth(name, key, false);
    return Map.of("instances", store.list(name));
  }

  @DeleteMapping("/internal/v1/registry/services/{name}/instances/{id}")
  ResponseEntity<?> delete(
      @PathVariable String name,
      @PathVariable String id,
      @RequestHeader(value = "X-Internal-Key", required = false) String key) {
    auth(name, key, true);
    store.remove(name, id);
    return ResponseEntity.noContent().build();
  }

  static class Unauthorized extends RuntimeException {}

  @ExceptionHandler(Unauthorized.class)
  ResponseEntity<?> unauthorized() {
    return ResponseEntity.status(401)
        .body(Map.of("code", "INTERNAL_AUTH_REQUIRED", "message", "Thiếu xác thực nội bộ"));
  }

  @ExceptionHandler({IllegalArgumentException.class, HttpMessageNotReadableException.class})
  ResponseEntity<?> invalid() {
    return ResponseEntity.badRequest()
        .body(Map.of("code", "VALIDATION_ERROR", "message", "Dữ liệu không hợp lệ"));
  }
}
