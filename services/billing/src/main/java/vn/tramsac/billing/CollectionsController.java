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
}
