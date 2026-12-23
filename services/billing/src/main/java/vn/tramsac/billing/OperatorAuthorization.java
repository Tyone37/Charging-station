package vn.tramsac.billing;

import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import java.net.URI;
import java.net.http.*;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Duration;
import java.util.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

@Component
class OperatorAuthorization {
  record Actor(String id, String role, String correlationId, boolean auditRead) {}

  private final String key, url, registry;
  private final ObjectMapper json;
  private final HttpClient client =
      HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(3)).build();

  OperatorAuthorization(
      @Value("${internal.key}") String key,
      @Value("${operations.url:http://operations:3002}") String url,
      @Value("${registry.url:}") String registry,
      ObjectMapper json) {
    this.registry = registry.replaceAll("/$", "");
    this.key = key;
    this.url = url.replaceAll("/$", "");
    this.json = json;
  }

  Actor actor(HttpServletRequest req) {
    String supplied = req.getHeader("X-Internal-Key");
    if (key.isBlank()
        || supplied == null
        || !MessageDigest.isEqual(
            key.getBytes(StandardCharsets.UTF_8), supplied.getBytes(StandardCharsets.UTF_8)))
      throw new Api.Error(401, "INTERNAL_AUTH_REQUIRED", "Thiếu xác thực nội bộ");
    String id = req.getHeader("X-Account-Id"),
        role = req.getHeader("X-Role"),
        correlation = req.getHeader("X-Correlation-Id");
    if (id == null || id.isBlank() || id.length() > 128 || role == null)
      throw new Api.Error(401, "SESSION_REQUIRED", "Cần đăng nhập");
    if (correlation == null || correlation.isBlank() || correlation.length() > 128)
      correlation = UUID.randomUUID().toString();
    return new Actor(id, role, correlation, "true".equalsIgnoreCase(req.getHeader("X-Audit-Read")));
  }

  void manager(Actor actor) {
    if (!"MANAGER".equals(actor.role()))
      throw new Api.Error(403, "ACCESS_DENIED", "Không đủ quyền");
  }

  void check(Actor actor, String station, String action) {
    manager(actor);
    var result =
        request(
            actor,
            "/internal/v1/authorization/check",
            Map.of("stationId", station, "action", action));
    if (!Boolean.TRUE.equals(result.get("allowed"))
        || !station.equals(result.get("stationId"))
        || !action.equals(result.get("action"))) unavailable();
  }

  List<String> stations(Actor actor) {
    manager(actor);
    Object ids =
        request(actor, "/internal/v1/authorization/stations?action=READ_BILLING", null)
            .get("stationIds");
    if (!(ids instanceof List<?> list)
        || list.stream().anyMatch(v -> !(v instanceof String s) || s.isBlank())) {
      unavailable();
      return List.of();
    }
    return ((List<?>) ids).stream().map(String.class::cast).distinct().sorted().toList();
  }

  private List<String> targets() throws Exception {
    if (registry.isBlank()) return List.of(url);
    var lookup =
        HttpRequest.newBuilder(
                URI.create(registry + "/internal/v1/registry/services/operations/instances"))
            .timeout(Duration.ofSeconds(2))
            .header("X-Internal-Key", key)
            .GET()
            .build();
    var result = client.send(lookup, HttpResponse.BodyHandlers.ofString());
    if (result.statusCode() != 200) unavailable();
    var addresses = new LinkedHashSet<String>();
    for (var entry : json.readTree(result.body()).path("instances")) {
      if (java.time.Instant.parse(entry.path("expiresAt").asText())
          .isAfter(java.time.Instant.now())) addresses.add(entry.path("baseUrl").asText());
    }
    if (addresses.isEmpty()) unavailable();
    return addresses.stream().limit(2).toList();
  }

  private Map<String, Object> request(Actor actor, String path, Map<String, Object> body) {
    try {
      // These authorization calls only read live grants. Never retry a denial.
      for (String target : targets()) {
        try {
          var req =
              HttpRequest.newBuilder(URI.create(target + path))
                  .timeout(Duration.ofSeconds(2))
                  .header("X-Internal-Key", key)
                  .header("X-Service-Name", "billing")
                  .header("X-Account-Id", actor.id())
                  .header("X-Role", actor.role())
                  .header("X-Correlation-Id", actor.correlationId())
                  .header("Content-Type", "application/json");
          if (body == null) req.GET();
          else req.POST(HttpRequest.BodyPublishers.ofString(json.writeValueAsString(body)));
          var response = client.send(req.build(), HttpResponse.BodyHandlers.ofString());
          if (response.statusCode() >= 500) continue;
          if (response.statusCode() == 404) throw Api.absent();
          if (response.statusCode() == 403)
            throw new Api.Error(403, "ACCESS_DENIED", "Không đủ quyền");
          if (response.statusCode() != 200) {
            unavailable();
          }
          return json.readValue(
              response.body(), new com.fasterxml.jackson.core.type.TypeReference<>() {});
        } catch (java.io.IOException unavailableTarget) {
          // Try another registered Operations instance within the caller's timeout.
        }
      }
      unavailable();
      return Map.of();
    } catch (Api.Error e) {
      throw e;
    } catch (Exception e) {
      if (e instanceof InterruptedException) Thread.currentThread().interrupt();
      unavailable();
      return Map.of();
    }
  }

  private static void unavailable() {
    throw new Api.Error(503, "DEPENDENCY_UNAVAILABLE", "Không kiểm tra được quyền trạm");
  }
}
