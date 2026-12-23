package vn.tramsac.billing;

import java.math.BigInteger;
import java.time.*;
import java.util.*;
import org.springframework.context.annotation.DependsOn;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

@Service
@DependsOn("billingMigrations")
class CollectionsService {
  static final ZoneId VN = ZoneId.of("Asia/Ho_Chi_Minh");
  private final JdbcTemplate db;

  CollectionsService(JdbcTemplate db) {
    this.db = db;
  }

  Map<String, Object> invoices(List<String> stations, Map<String, String> filters) {
    String status = filters.get("invoiceStatus"), attempt = filters.get("attemptStatus");
    if (status != null && !Set.of("UNPAID", "PAID", "NO_PAYMENT_REQUIRED").contains(status))
      throw Api.invalid();
    if (attempt != null
        && !Set.of("PENDING", "VERIFY_PENDING", "FAILED", "SUCCEEDED").contains(attempt))
      throw Api.invalid();
    String cursor = filters.getOrDefault("cursor", "");
    if (cursor.length() > 64) throw Api.invalid();
    LocalDate first = filters.containsKey("from") ? LocalDate.parse(filters.get("from")) : null;
    LocalDate last = filters.containsKey("to") ? LocalDate.parse(filters.get("to")) : null;
    if (first != null && last != null && last.isBefore(first)) throw Api.invalid();
    if (stations.isEmpty()) return Map.of("items", List.of());
    var args = new ArrayList<Object>(stations);
    String sql =
        "SELECT i.invoice_id,i.booking_id,i.status,i.created_at,i.total_vnd FROM invoices i WHERE"
            + " i.station_id IN ("
            + String.join(",", Collections.nCopies(stations.size(), "?"))
            + ") AND i.invoice_id>?";
    args.add(cursor);
    if (status != null) {
      sql += " AND i.status=?";
      args.add(status);
    }
    if (attempt != null) {
      sql +=
          " AND EXISTS (SELECT 1 FROM payment_attempts a WHERE a.invoice_id=i.invoice_id AND"
              + " a.status=?)";
      args.add(attempt);
    }
    // Existing created_at values are UTC ISO strings with variable fractional precision.
    if (first != null) {
      sql += " AND LEFT(i.created_at,19)>=?";
      args.add(first.atStartOfDay(VN).toInstant().toString().substring(0, 19));
    }
    if (last != null) {
      sql += " AND LEFT(i.created_at,19)<?";
      args.add(last.plusDays(1).atStartOfDay(VN).toInstant().toString().substring(0, 19));
    }
    var items =
        db.query(
            sql + " ORDER BY i.invoice_id LIMIT 51",
            (rs, n) ->
                Map.of(
                    "invoiceId",
                    rs.getString(1),
                    "bookingId",
                    rs.getString(2),
                    "status",
                    rs.getString(3),
                    "createdAt",
                    rs.getString(4),
                    "totalVnd",
                    rs.getString(5)),
            args.toArray());
    if (items.size() <= 50) return Map.of("items", items);
    return Map.of("items", items.subList(0, 50), "nextCursor", items.get(49).get("invoiceId"));
  }

  Map<String, Object> summary(List<String> stations, String from, String to) {
    LocalDate first = LocalDate.parse(from), last = LocalDate.parse(to);
    if (!first.toString().equals(from) || !last.toString().equals(to) || last.isBefore(first))
      throw Api.invalid();
    Instant start = first.atStartOfDay(VN).toInstant(),
        end = last.plusDays(1).atStartOfDay(VN).toInstant();
    var groups = new TreeMap<String, Map<String, Object>>();
    BigInteger total = BigInteger.ZERO;
    long count = 0, unknown = 0;
    if (!stations.isEmpty()) {
      String placeholders = String.join(",", Collections.nCopies(stations.size(), "?"));
      String scope =
          " FROM collections c JOIN invoices i ON i.invoice_id=c.invoice_id WHERE i.station_id IN ("
              + placeholders
              + ") AND CAST(c.amount_vnd AS DECIMAL(30,0))>0";
      unknown =
          db.queryForObject(
              "SELECT COUNT(*)" + scope + " AND c.recorded_success_at IS NULL",
              Long.class,
              stations.toArray());
      var args = new ArrayList<Object>(stations);
      args.add(LocalDateTime.ofInstant(start, ZoneOffset.UTC));
      args.add(LocalDateTime.ofInstant(end, ZoneOffset.UTC));
      // Group UTC rows in Java to avoid relying on installed MySQL timezone tables. Money never
      // uses floating point.
      var rows =
          db.query(
              "SELECT i.station_id,c.recorded_success_at,c.amount_vnd"
                  + scope
                  + " AND c.recorded_success_at>=? AND c.recorded_success_at<?",
              (rs, n) ->
                  Map.of(
                      "station",
                      rs.getString(1),
                      "time",
                      rs.getObject(2, LocalDateTime.class),
                      "amount",
                      rs.getString(3)),
              args.toArray());
      for (var row : rows) {
        String station = (String) row.get("station"),
            date =
                ((LocalDateTime) row.get("time"))
                    .atOffset(ZoneOffset.UTC)
                    .atZoneSameInstant(VN)
                    .toLocalDate()
                    .toString();
        BigInteger amount = new BigInteger((String) row.get("amount"));
        var group =
            groups.computeIfAbsent(
                station + "\n" + date,
                k ->
                    new LinkedHashMap<>(
                        Map.of(
                            "stationId",
                            station,
                            "date",
                            date,
                            "totalVnd",
                            "0",
                            "collectionCount",
                            0L)));
        group.put(
            "totalVnd", new BigInteger((String) group.get("totalVnd")).add(amount).toString());
        group.put("collectionCount", (Long) group.get("collectionCount") + 1);
        total = total.add(amount);
        count++;
      }
    }
    var out = new LinkedHashMap<String, Object>();
    out.put("timezone", VN.getId());
    out.put("from", from);
    out.put("to", to);
    out.put("fromUtc", start.toString());
    out.put("toExclusiveUtc", end.toString());
    out.put("stationIds", stations);
    out.put("groups", new ArrayList<>(groups.values()));
    out.put("totalVnd", total.toString());
    out.put("collectionCount", count);
    out.put("complete", unknown == 0);
    out.put("legacyUnknownCount", unknown);
    return out;
  }
}
