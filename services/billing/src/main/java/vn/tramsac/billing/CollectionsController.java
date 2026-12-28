package vn.tramsac.billing;

import jakarta.servlet.http.HttpServletRequest;
import java.util.*;
import org.springframework.web.bind.annotation.*;

@RestController
class CollectionsController {
  private final OperatorAuthorization auth;
  private final CollectionsService service;

  CollectionsController(OperatorAuthorization auth, CollectionsService service) {
    this.auth = auth;
    this.service = service;
  }

  @GetMapping("/api/v1/operator/collections/summary")
  Map<String, Object> summary(
      @RequestParam(required = false) String stationId,
      @RequestParam String from,
      @RequestParam String to,
      HttpServletRequest req) {
    var actor = auth.actor(req);
    List<String> stations;
    if (stationId == null) stations = auth.stations(actor);
    else {
      if (stationId.isBlank() || stationId.length() > 128) throw Api.invalid();
      auth.check(actor, stationId, "READ_BILLING");
      stations = List.of(stationId);
    }
    return service.summary(stations, from, to);
  }

  record RevenueRequest(List<String> stationIds, long from, long to, int buckets) {}

  @PostMapping("/internal/v1/collections/revenue")
  List<Map<String, Object>> revenue(@RequestBody RevenueRequest input, HttpServletRequest req) {
    var actor = auth.actor(req);
    if (!"operations".equals(req.getHeader("X-Service-Name"))
        || !Set.of("ADMIN", "MANAGER").contains(actor.role()))
      throw new Api.Error(403, "ACCESS_DENIED", "Chỉ Operations được lấy số liệu doanh thu");
    var ids = input.stationIds();
    if (ids == null || ids.stream().anyMatch(id -> id == null || id.isBlank() || id.length() > 128)
        || input.buckets() < 1 || input.buckets() > 24 || input.from() < 0
        || input.to() <= input.from() || input.to() - input.from() > 7 * 86400000L)
      throw Api.invalid();
    return service.revenue(ids, input.from(), input.to(), input.buckets());
  }

  @GetMapping("/api/v1/operator/collections/details")
  Map<String, Object> details(@RequestParam String stationId, @RequestParam String kind,
      @RequestParam(defaultValue = "0") int page, HttpServletRequest req) {
    var actor = auth.actor(req);
    if (stationId.isBlank() || stationId.length() > 128 || page < 0
        || !Set.of("actual", "debt", "billed").contains(kind)) throw Api.invalid();
    if (!"ADMIN".equals(actor.role())) auth.check(actor, stationId, "READ_BILLING");
    return service.details(stationId, kind, page);
  }
}
