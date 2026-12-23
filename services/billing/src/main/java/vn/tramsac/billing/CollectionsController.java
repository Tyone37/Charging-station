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

  @GetMapping("/api/v1/operator/invoices")
  Map<String, Object> invoices(@RequestParam Map<String, String> filters, HttpServletRequest req) {
    return service.invoices(scope(req, filters.get("stationId")), filters);
  }

  @GetMapping("/api/v1/operator/collections/summary")
  Map<String, Object> summary(
      @RequestParam(required = false) String stationId,
      @RequestParam String from,
      @RequestParam String to,
      HttpServletRequest req) {
    return service.summary(scope(req, stationId), from, to);
  }

  private List<String> scope(HttpServletRequest req, String stationId) {
    var actor = auth.actor(req);
    List<String> stations;
    if (stationId == null) stations = auth.stations(actor);
    else {
      if (stationId.isBlank() || stationId.length() > 128) throw Api.invalid();
      auth.check(actor, stationId, "READ_BILLING");
      stations = List.of(stationId);
    }
    return stations;
  }
}
