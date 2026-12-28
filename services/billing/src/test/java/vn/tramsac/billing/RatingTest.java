package vn.tramsac.billing;

import static org.junit.jupiter.api.Assertions.*;
import java.util.*;
import org.junit.jupiter.api.Test;
import org.springframework.transaction.annotation.Transactional;

class RatingTest extends P2TestSupport {
  @Test @Transactional
  void onlyOwnerCanRatePaidInvoiceOnce() {
    String id = invoice("1234","station-1"), owner = "customer-1";
    var body = Map.<String,Object>of("score",6,"feedback"," Rất tốt ");
    assertThrows(Api.Error.class, () -> billing.rate(owner,id,body));
    var ids = List.of((String)billing.invoice(id).get("bookingId"));
    assertTrue(billing.bookingRatings(owner,ids).isEmpty());
    db.update("UPDATE invoices SET status='PAID' WHERE invoice_id=?",id);
    assertEquals(0,billing.bookingRatings(owner,ids).get(0).get("score"));
    assertThrows(Api.Error.class, () -> billing.rate("other",id,body));
    assertThrows(Api.Error.class, () -> billing.rate(owner,id,Map.of("score",7)));
    billing.rate(owner,id,body);
    billing.rate(owner,id,body);
    assertThrows(Api.Error.class, () -> billing.rate(owner,id,Map.of("score",1)));
    assertEquals(6,billing.invoice(id).get("serviceScore"));
    assertEquals(6,billing.bookingRatings(owner,ids).get(0).get("score"));
    assertTrue(billing.bookingRatings("other",ids).isEmpty());
    assertEquals("Rất tốt",billing.ratings(List.of("station-1")).get(0).get("feedback"));
    assertTrue(billing.ratings(List.of("station-2")).isEmpty());
    assertTrue(billing.ratings(List.of()).isEmpty());
    String another = invoice("444","station-1");
    db.update("UPDATE invoices SET status='PAID' WHERE invoice_id=?",another);
    billing.rate(owner,another,Map.of("score",1));
    assertEquals(2,billing.ratings(null).size());
  }
}
