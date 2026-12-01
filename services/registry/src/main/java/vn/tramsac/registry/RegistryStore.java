package vn.tramsac.registry;

import java.net.URI;
import java.time.*;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

@Component
class RegistryStore {
  static final Set<String> NAMES = Set.of("identity", "operations", "billing");

  record Instance(String name, String id, String url, long expiresAt) {}

  private final Clock clock;
  private final long ttl;
  private final ConcurrentHashMap<String, Instance> instances = new ConcurrentHashMap<>();

  @org.springframework.beans.factory.annotation.Autowired
  RegistryStore(@Value("${registry.ttl-ms:30000}") long ttl) {
    this(Clock.systemUTC(), ttl);
  }

  RegistryStore(Clock clock, long ttl) {
    if (ttl < 1) throw new IllegalArgumentException("TTL must be positive");
    this.clock = clock;
    this.ttl = ttl;
  }

  private static void validate(String name, String id) {
    if (!NAMES.contains(name) || !id.matches("[a-zA-Z0-9_-]{1,100}"))
      throw new IllegalArgumentException();
  }

  void put(String name, String id, String base) {
    validate(name, id);
    URI uri = URI.create(base);
    if (!Set.of("http", "https").contains(uri.getScheme())
        || uri.getHost() == null
        || uri.getUserInfo() != null
        || uri.getQuery() != null
        || uri.getFragment() != null
        || (!uri.getPath().isEmpty() && !"/".equals(uri.getPath())))
      throw new IllegalArgumentException();
    instances.put(
        name + "/" + id, new Instance(name, id, base.replaceAll("/$", ""), clock.millis() + ttl));
  }

  List<Map<String, Object>> list(String name) {
    if (!NAMES.contains(name)) throw new IllegalArgumentException();
    long now = clock.millis();
    return instances.values().stream()
        .filter(i -> i.name().equals(name) && i.expiresAt() > now)
        .sorted(Comparator.comparing(Instance::id))
        .map(
            i ->
                Map.<String, Object>of(
                    "instanceId",
                    i.id(),
                    "baseUrl",
                    i.url(),
                    "expiresAt",
                    Instant.ofEpochMilli(i.expiresAt()).toString()))
        .toList();
  }

  void remove(String name, String id) {
    validate(name, id);
    instances.remove(name + "/" + id);
  }

  @Scheduled(fixedDelay = 1000)
  void cleanup() {
    long now = clock.millis();
    instances.entrySet().removeIf(e -> e.getValue().expiresAt() <= now);
  }
}
