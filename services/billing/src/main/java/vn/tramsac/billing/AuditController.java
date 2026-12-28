package vn.tramsac.billing;

import jakarta.servlet.http.HttpServletRequest;
import java.nio.charset.StandardCharsets;
import java.time.*;
import java.util.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.bind.annotation.*;

@RestController
class AuditController {
  private final OperatorAuthorization auth;
  private final JdbcTemplate db;

  AuditController(OperatorAuthorization auth, JdbcTemplate db) {
    this.auth = auth;
    this.db = db;
  }

  @GetMapping("/internal/v1/audit")
  Map<String, Object> audit(
      @RequestParam String from,
      @RequestParam String to,
      @RequestParam(required = false) String actorId,
      @RequestParam(required = false) String action,
      @RequestParam(required = false) String resourceId,
      @RequestParam(required = false) String stationId,
      @RequestParam(defaultValue = "50") int limit,
      @RequestParam(required = false) String cursor,
      HttpServletRequest req) {
    var actor = auth.actor(req);
    if (!"gateway".equals(req.getHeader("X-Service-Name"))
        || !"ADMIN".equals(actor.role())
        || !actor.auditRead())
      throw new Api.Error(403, "ACCESS_DENIED", "Không đủ quyền đọc nhật ký");
    Instant start = Instant.parse(from), end = Instant.parse(to);
    if (!end.isAfter(start) || limit < 1 || limit > 100) throw Api.invalid();
    var sql =
        new StringBuilder(
            "SELECT"
                + " audit_id,occurred_at,actor,action,resource_type,resource_id,station_id,result_code,correlation_id"
                + " FROM audit_log WHERE occurred_at>=? AND occurred_at<?");
    var args = new ArrayList<Object>();
    args.add(LocalDateTime.ofInstant(start, ZoneOffset.UTC));
    args.add(LocalDateTime.ofInstant(end, ZoneOffset.UTC));
    String[] columns = {"actor", "action", "resource_id", "station_id"};
    String[] values = {actorId, action, resourceId, stationId};
    for (int i = 0; i < columns.length; i++)
      if (values[i] != null) {
        if (values[i].isBlank() || values[i].length() > 128) throw Api.invalid();
        sql.append(" AND ").append(columns[i]).append("=?");
        args.add(values[i]);
      }
    if (cursor != null) {
      try {
        String[] parts =
            new String(Base64.getUrlDecoder().decode(cursor), StandardCharsets.UTF_8)
                .split("\\|", -1);
        if (parts.length != 2) throw Api.invalid();
        var time = LocalDateTime.ofInstant(Instant.parse(parts[0]), ZoneOffset.UTC);
        long id = Long.parseLong(parts[1]);
        sql.append(" AND (occurred_at>? OR (occurred_at=? AND audit_id>?))");
        args.add(time);
        args.add(time);
        args.add(id);
      } catch (Exception e) {
        throw Api.invalid();
      }
    }
    sql.append(" ORDER BY occurred_at,audit_id LIMIT ?");
    args.add(limit + 1);
    var items =
        db.query(
            sql.toString(),
            (rs, n) -> {
              var row = new LinkedHashMap<String, Object>();
              row.put("auditId", rs.getString("audit_id"));
              row.put("source", "billing");
              row.put(
                  "occurredAt",
                  rs.getObject("occurred_at", LocalDateTime.class)
                      .toInstant(ZoneOffset.UTC)
                      .toString());
              row.put("actorId", rs.getString("actor"));
              row.put("action", rs.getString("action"));
              row.put("resourceType", rs.getString("resource_type"));
              row.put("resourceId", rs.getString("resource_id"));
              row.put("stationId", rs.getString("station_id"));
              row.put("resultCode", rs.getString("result_code"));
              row.put("correlationId", rs.getString("correlation_id"));
              return row;
            },
            args.toArray());
    String next = null;
    if (items.size() > limit) {
      items.removeLast();
      var last = items.getLast();
      next =
          Base64.getUrlEncoder()
              .withoutPadding()
              .encodeToString(
                  (last.get("occurredAt") + "|" + last.get("auditId"))
                      .getBytes(StandardCharsets.UTF_8));
    }
    var out = new LinkedHashMap<String, Object>();
    out.put("items", items);
    out.put("nextCursor", next);
    return out;
  }
}
