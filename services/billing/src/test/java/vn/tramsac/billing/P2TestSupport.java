package vn.tramsac.billing;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.sun.net.httpserver.HttpServer;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.time.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.junit.jupiter.api.BeforeEach;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.support.TransactionTemplate;

@SpringBootTest(
    properties = {
      "worker.enabled=false",
      "registry.url=",
      "internal.key=test-secret",
      "payment.key=01234567890123456789012345678901"
    })
@AutoConfigureMockMvc
abstract class P2TestSupport {
  static final String PAYMENT_KEY = "01234567890123456789012345678901";
  static final ObjectMapper JSON = new ObjectMapper();
  static final Map<String, Map<String, Object>> PROOFS = new ConcurrentHashMap<>();
  static final AtomicInteger SOURCE_GETS = new AtomicInteger(),
      SOURCE_PUTS = new AtomicInteger(),
      AUTH_STATUS = new AtomicInteger(200);
  static final AtomicBoolean VERIFY_ALLOWED = new AtomicBoolean(true),
      EMPTY_SCOPE = new AtomicBoolean(false),
      BAD_SIGNATURE = new AtomicBoolean(false);
  static HttpServer server;

  static {
    try {
      server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
      server.setExecutor(
          Executors.newCachedThreadPool(
              r -> {
                var thread = new Thread(r);
                thread.setDaemon(true);
                return thread;
              }));
      server.createContext(
          "/internal/v1/authorization",
          exchange -> {
            int status = AUTH_STATUS.get();
            Map<String, Object> out = Map.of();
            try {
              if (!"billing".equals(exchange.getRequestHeaders().getFirst("X-Service-Name")))
                status = 403;
              if (exchange.getRequestMethod().equals("GET"))
                out =
                    Map.of(
                        "stationIds",
                        EMPTY_SCOPE.get() ? List.of() : List.of("station-1", "station-2"),
                        "grants",
                        List.of(),
                        "checkedAt",
                        Instant.now().toString());
              else {
                var body = JSON.readValue(exchange.getRequestBody(), Map.class);
                String station = (String) body.get("stationId"),
                    action = (String) body.get("action");
                if (!Set.of("station-1", "station-2").contains(station)) status = 404;
                else if ("VERIFY_PAYMENT".equals(action) && !VERIFY_ALLOWED.get()) status = 403;
                out =
                    Map.of(
                        "allowed",
                        true,
                        "stationId",
                        station,
                        "action",
                        action,
                        "grantVersion",
                        1,
                        "checkedAt",
                        Instant.now().toString());
              }
              byte[] bytes = JSON.writeValueAsBytes(out);
              exchange.sendResponseHeaders(status, bytes.length);
              exchange.getResponseBody().write(bytes);
            } finally {
              exchange.close();
            }
          });
      server.createContext(
          "/internal/v1/simulated-charges/",
          exchange -> {
            try {
              if (exchange.getRequestMethod().equals("GET")) SOURCE_GETS.incrementAndGet();
              else SOURCE_PUTS.incrementAndGet();
              String path = exchange.getRequestURI().getPath(),
                  attempt = path.substring(path.lastIndexOf('/') + 1);
              var proof = PROOFS.get(attempt);
              if (proof == null) {
                exchange.sendResponseHeaders(404, -1);
                return;
              }
              String raw = JSON.writeValueAsString(proof), sent = Instant.now().toString();
              exchange.getResponseHeaders().set("X-Source-Id", "payment");
              exchange.getResponseHeaders().set("X-Sent-At", sent);
              exchange
                  .getResponseHeaders()
                  .set(
                      "X-Signature",
                      BAD_SIGNATURE.get()
                          ? "00"
                          : sign(sent, exchange.getRequestMethod(), path, raw));
              byte[] bytes = raw.getBytes(StandardCharsets.UTF_8);
              exchange.sendResponseHeaders(200, bytes.length);
              exchange.getResponseBody().write(bytes);
            } catch (Exception e) {
              throw new RuntimeException(e);
            } finally {
              exchange.close();
            }
          });
      server.start();
    } catch (Exception e) {
      throw new ExceptionInInitializerError(e);
    }
  }

  @DynamicPropertySource
  static void properties(DynamicPropertyRegistry properties) {
    boolean mysql = "1".equals(System.getenv("BILLING_MYSQL_TEST"));
    properties.add(
        "spring.datasource.url",
        () ->
            mysql
                ? env(
                    "BILLING_TEST_JDBC_URL",
                    "jdbc:mysql://127.0.0.1:3308/billing_tests?useSSL=false&allowPublicKeyRetrieval=true&connectionTimeZone=UTC")
                : "jdbc:h2:mem:p2billing;MODE=MySQL;DB_CLOSE_DELAY=-1;LOCK_TIMEOUT=15000");
    properties.add(
        "spring.datasource.driver-class-name",
        () -> mysql ? "com.mysql.cj.jdbc.Driver" : "org.h2.Driver");
    properties.add(
        "spring.datasource.username",
        () -> mysql ? env("BILLING_TEST_DB_USER", "billing_app") : "sa");
    properties.add(
        "spring.datasource.password",
        () -> mysql ? env("BILLING_TEST_DB_PASSWORD", "local_billing_only") : "");
    properties.add("operations.url", () -> "http://127.0.0.1:" + server.getAddress().getPort());
    properties.add("payment.url", () -> "http://127.0.0.1:" + server.getAddress().getPort());
  }

  static String env(String name, String fallback) {
    String value = System.getenv(name);
    return value == null ? fallback : value;
  }

  static String sign(String sent, String method, String path, String raw) throws Exception {
    var mac = Mac.getInstance("HmacSHA256");
    mac.init(new SecretKeySpec(PAYMENT_KEY.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
    return HexFormat.of()
        .formatHex(
            mac.doFinal(
                (sent + "\n" + method + "\n" + path + "\n" + raw)
                    .getBytes(StandardCharsets.UTF_8)));
  }

  @Autowired BillingService billing;
  @Autowired CollectionsService collections;
  @Autowired ReconciliationService reconciliation;
  @Autowired PaymentEvidenceService evidence;
  @Autowired BillingMigrations migrations;
  @Autowired JdbcTemplate db;
  @Autowired TransactionTemplate tx;
  @Autowired SourceAuth source;
  @Autowired ObjectMapper json;
  @Autowired MockMvc mvc;
  final OperatorAuthorization.Actor manager =
      new OperatorAuthorization.Actor("manager-1", "MANAGER", "p2-correlation", false);
  String scope;

  @BeforeEach
  void resetSource() {
    scope = UUID.randomUUID().toString();
    AUTH_STATUS.set(200);
    VERIFY_ALLOWED.set(true);
    EMPTY_SCOPE.set(false);
    BAD_SIGNATURE.set(false);
    SOURCE_GETS.set(0);
    SOURCE_PUTS.set(0);
  }

  String invoice(String amount, String station) {
    String session = UUID.randomUUID().toString();
    var snapshot =
        Map.<String, Object>ofEntries(
            Map.entry("eventId", "event-" + session),
            Map.entry("correlationId", "p2-test"),
            Map.entry("sessionId", session),
            Map.entry("bookingId", "booking-" + session),
            Map.entry("stationId", station),
            Map.entry("customerId", "customer-1"),
            Map.entry("portId", "port-1"),
            Map.entry("stationLabel", "Trạm"),
            Map.entry("portLabel", "Cổng"),
            Map.entry("startedAt", "2026-01-01T00:00:00Z"),
            Map.entry("endedAt", "2026-01-01T01:00:00Z"),
            Map.entry("energyWh", "1000"),
            Map.entry("tariffVersion", "tariff-1"),
            Map.entry("priceVndPerKwh", amount),
            Map.entry("currency", "VND"),
            Map.entry("finalizedAt", "2026-01-01T01:00:01Z"));
    return (String) billing.finalizeSession(session, snapshot).body().get("invoiceId");
  }

  String attempt(String invoice) {
    return (String)
        billing
            .newAttempt(invoice, "customer-1", UUID.randomUUID().toString(), "{}")
            .body()
            .get("attemptId");
  }

  Map<String, Object> proof(String invoice, String attempt, String outcome) {
    return new TreeMap<>(
        Map.of(
            "eventId",
            "result-" + UUID.randomUUID(),
            "attemptId",
            attempt,
            "invoiceId",
            invoice,
            "paymentRef",
            "ref-" + UUID.randomUUID(),
            "amountVnd",
            billing.invoice(invoice).get("totalVnd"),
            "currency",
            "VND",
            "outcome",
            outcome,
            "occurredAt",
            "2026-12-03T16:59:00Z"));
  }

  Map<String, Object> versions(String invoice, String attempt) {
    var body = new LinkedHashMap<String, Object>();
    body.put("expectedInvoiceVersion", billing.invoice(invoice).get("version"));
    body.put(
        "expectedAttemptVersion",
        billing.attempts(invoice).stream()
            .filter(a -> a.get("attemptId").equals(attempt))
            .findFirst()
            .orElseThrow()
            .get("version"));
    body.put("reason", "Đã kiểm tra nguồn thanh toán");
    return body;
  }

  String receive(Map<String, Object> proof) throws Exception {
    String raw = json.writeValueAsString(proof), sent = Instant.now().toString();
    return evidence
        .receive("payment", sent, sign(sent, "GET", "/proof", raw), "GET", "/proof", raw)
        .id();
  }

  String paid(String amount, String station, Instant recorded) {
    String invoice = invoice(amount, station), attempt = attempt(invoice);
    billing.applyProof(proof(invoice, attempt, "SUCCEEDED"));
    db.update(
        "UPDATE collections SET recorded_success_at=? WHERE invoice_id=?",
        LocalDateTime.ofInstant(recorded, ZoneOffset.UTC),
        invoice);
    return invoice;
  }
}
