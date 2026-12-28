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

  // One snapshot for invoice totals, outstanding debt and the unique receipt per invoice.
  List<Map<String, Object>> revenue(List<String> stations, long from, long to, int buckets) {
    if (stations.isEmpty()) return List.of();
    var args = new ArrayList<Object>();
    var sql = new StringBuilder("""
        SELECT i.station_id, COUNT(*) AS invoices,
          SUM(CAST(i.total_vnd AS DECIMAL(32,0))) AS billed,
          SUM(CASE WHEN i.status='UNPAID' THEN CAST(i.total_vnd AS DECIMAL(32,0)) ELSE 0 END) AS debt,
          SUM(CASE WHEN i.status='UNPAID' THEN 1 ELSE 0 END) AS unpaid,
          COUNT(c.invoice_id) AS receipts,
          COALESCE(SUM(CAST(c.amount_vnd AS DECIMAL(32,0))),0) AS paid,
          COUNT(c.invoice_id)-COUNT(c.recorded_success_at) AS undated
        """);
    for (int n = 0; n < buckets; n++) {
      sql.append(", SUM(CASE WHEN c.recorded_success_at>=? AND c.recorded_success_at<?")
          .append(" THEN CAST(c.amount_vnd AS DECIMAL(32,0)) ELSE 0 END) AS b").append(n);
      for (int edge = n; edge <= n + 1; edge++) {
        long ms = from + (to - from) * edge / buckets;
        args.add(LocalDateTime.ofInstant(Instant.ofEpochMilli(ms), ZoneOffset.UTC));
      }
    }
    sql.append(" FROM invoices i LEFT JOIN collections c ON c.invoice_id=i.invoice_id")
        .append(" AND CAST(c.amount_vnd AS DECIMAL(32,0))>0 WHERE i.station_id IN (")
        .append(String.join(",", Collections.nCopies(stations.size(), "?")))
        .append(") GROUP BY i.station_id");
    args.addAll(stations);
    return db.query(sql.toString(), (rs, row) -> {
      var values = new ArrayList<String>();
      for (int n = 0; n < buckets; n++)
        values.add(rs.getBigDecimal("b" + n).toBigIntegerExact().toString());
      return Map.<String, Object>of(
          "stationId", rs.getString("station_id"), "buckets", values,
          "paid", rs.getBigDecimal("paid").toBigIntegerExact().toString(),
          "debt", rs.getBigDecimal("debt").toBigIntegerExact().toString(),
          "billed", rs.getBigDecimal("billed").toBigIntegerExact().toString(),
          "invoiceCount", rs.getLong("invoices"), "unpaidCount", rs.getLong("unpaid"),
          "receiptCount", rs.getLong("receipts"), "undatedCount", rs.getLong("undated"));
    }, args.toArray());
  }

  Map<String, Object> details(String station, String kind, int page) {
    String where = switch (kind) {
      case "actual" -> " AND c.invoice_id IS NOT NULL";
      case "debt" -> " AND i.status='UNPAID'";
      case "billed" -> "";
      default -> throw Api.invalid();
    };
    String order = kind.equals("actual") ? "c.recorded_success_at" : "i.created_at";
    int size = 10;
    var items = db.query("""
        SELECT i.invoice_id,i.created_at,i.status,i.total_vnd,c.amount_vnd,c.recorded_success_at
        FROM invoices i LEFT JOIN collections c ON i.invoice_id=c.invoice_id
          AND CAST(c.amount_vnd AS DECIMAL(32,0))>0
        WHERE i.station_id=?
        """ + where + " ORDER BY " + order + " DESC,i.invoice_id LIMIT ? OFFSET ?", (rs,n) -> {
          var paidAt = rs.getObject("recorded_success_at", LocalDateTime.class);
          return Map.of("invoiceId",rs.getString("invoice_id"),"createdAt",rs.getString("created_at"),
              "status",rs.getString("status"),"paidAt",paidAt == null ? "" : paidAt.toInstant(ZoneOffset.UTC).toString(),
              "amount",rs.getString(kind.equals("actual") ? "amount_vnd" : "total_vnd"));
        },station,size+1,(long) page*size);
    return Map.of("items",items.stream().limit(size).toList(),"more",items.size()>size);
  }
}
