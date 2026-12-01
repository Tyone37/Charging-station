package vn.tramsac.registry;

import static org.junit.jupiter.api.Assertions.*;

import java.time.*;
import org.junit.jupiter.api.Test;

class RegistryTest {
  @Test
  void ttlIsServerOwnedAndRenewalReplacesAddress() {
    var clock = new MutableClock();
    var registry = new RegistryStore(clock, 1000);
    registry.put("billing", "one", "http://billing:8081");
    assertEquals(1, registry.list("billing").size());
    clock.now = 999;
    registry.put("billing", "one", "http://other:8081");
    clock.now = 1001;
    assertEquals("http://other:8081", registry.list("billing").getFirst().get("baseUrl"));
    clock.now = 2000;
    assertTrue(registry.list("billing").isEmpty());
  }

  @Test
  void refusesUnknownNamesAndNonHttpUrls() {
    var registry = new RegistryStore(Clock.systemUTC(), 1000);
    assertThrows(IllegalArgumentException.class, () -> registry.put("evil", "one", "http://a"));
    assertThrows(
        IllegalArgumentException.class, () -> registry.put("billing", "one", "file:///tmp/x"));
    assertThrows(
        IllegalArgumentException.class, () -> registry.put("billing", "one", "http://user:pass@a"));
  }

  static class MutableClock extends Clock {
    long now;

    public ZoneId getZone() {
      return ZoneOffset.UTC;
    }

    public Clock withZone(ZoneId zone) {
      return this;
    }

    public Instant instant() {
      return Instant.ofEpochMilli(now);
    }
  }
}
