package vn.tramsac.billing;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.net.URI;
import java.net.http.*;
import java.time.Duration;
import java.util.Map;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

@Component
class Registration {
  private final String registry, base, key, instance;
  private final ObjectMapper json;
  private final HttpClient client =
      HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(2)).build();

  Registration(
      @Value("${registry.url:}") String registry,
      @Value("${service.base-url}") String base,
      @Value("${registry.key}") String key,
      @Value("${service.instance-id}") String instance,
      ObjectMapper json) {
    this.registry = registry.replaceAll("/$", "");
    this.base = base;
    this.key = key;
    this.instance = instance;
    this.json = json;
  }

  @Scheduled(initialDelay = 1000, fixedDelayString = "${REGISTRY_HEARTBEAT_MS:10000}")
  void heartbeat() {
    if (registry.isBlank()) return;
    try {
      var request =
          HttpRequest.newBuilder(
                  URI.create(
                      registry + "/internal/v1/registry/services/billing/instances/" + instance))
              .timeout(Duration.ofSeconds(3))
              .header("Content-Type", "application/json")
              .header("X-Internal-Key", key)
              .PUT(
                  HttpRequest.BodyPublishers.ofString(
                      json.writeValueAsString(Map.of("baseUrl", base))))
              .build();
      client.send(request, HttpResponse.BodyHandlers.discarding());
    } catch (Exception e) {
      if (e instanceof InterruptedException) Thread.currentThread().interrupt();
    }
  }
}
