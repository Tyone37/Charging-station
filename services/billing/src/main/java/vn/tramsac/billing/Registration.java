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
  private static final org.slf4j.Logger log = org.slf4j.LoggerFactory.getLogger(Registration.class);
  private final BillingService billing;
  private final String registry, base, key, instance;
  private final ObjectMapper json;
  private final HttpClient client =
      HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(2)).build();

  Registration(
      @Value("${registry.url:}") String registry,
      @Value("${service.base-url}") String base,
      @Value("${registry.key}") String key,
      @Value("${service.instance-id}") String instance,
      @Value("${ADVERTISE_CONTAINER_IP:false}") boolean advertise,
      @Value("${server.port}") int port,
      BillingService billing,
      ObjectMapper json)
      throws java.net.UnknownHostException {
    this.billing = billing;
    this.registry = registry.replaceAll("/$", "");
    this.base =
        advertise
            ? "http://" + java.net.InetAddress.getLocalHost().getHostAddress() + ":" + port
            : base;
    this.key = key;
    this.instance = instance;
    this.json = json;
  }

  @Scheduled(initialDelay = 1000, fixedDelayString = "${REGISTRY_HEARTBEAT_MS:10000}")
  void heartbeat() {
    register(true);
  }

  @jakarta.annotation.PreDestroy
  void deregister() {
    register(false);
  }

  private synchronized void register(boolean active) {
    if (registry.isBlank()) return;
    try {
      if (active) billing.ready();
      var request =
          HttpRequest.newBuilder(
                  URI.create(
                      registry + "/internal/v1/registry/services/billing/instances/" + instance))
              .timeout(Duration.ofSeconds(3))
              .header("Content-Type", "application/json")
              .header("X-Internal-Key", key);
      if (active)
        request.PUT(
            HttpRequest.BodyPublishers.ofString(json.writeValueAsString(Map.of("baseUrl", base))));
      else request.DELETE();
      int status =
          client.send(request.build(), HttpResponse.BodyHandlers.discarding()).statusCode();
      if (status / 100 != 2) log.warn("Registry HTTP {} for {}", status, instance);
    } catch (Exception e) {
      log.warn("Registry update failed for {} ({})", instance, e.getClass().getSimpleName());
      if (e instanceof InterruptedException) Thread.currentThread().interrupt();
    }
  }
}
