package vn.tramsac.billing;

import static org.junit.jupiter.api.Assertions.*;
import java.time.Instant;
import java.util.*;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

class WalletTest extends P2TestSupport {
  @Autowired WalletService wallet;

  @Test @Transactional
  void duplicateCallbacksAndPaymentsOnlyMoveFundsOnce() throws Exception {
    String user="customer-1", invoice=invoice("828","station-1");
    var body=Map.<String,Object>of("amount",20000);
    String id=(String)wallet.topup(user,scope,body).get("id");
    assertEquals(id,wallet.topup(user,scope,body).get("id"));
    assertEquals(0L,wallet.view(user).get("balance"));
    assertEquals(0L,wallet.notifications(user).get("unreadCount"));
    String path="/internal/v1/payment-results", sent=Instant.now().toString();
    String raw=json.writeValueAsString(Map.of("attemptId",id,"invoiceId",id,"amountVnd","20000",
      "currency","VND","eventId",scope,"paymentRef","stripe-"+scope,"outcome","SUCCEEDED","occurredAt",sent));
    for(int i=0;i<2;i++) evidence.apply("payment",sent,sign(sent,"POST",path,raw),"POST",path,raw);
    assertEquals(20000L,wallet.view(user).get("balance"));
    wallet.pay(user,invoice);
    wallet.pay(user,invoice);
    assertEquals(19172L,wallet.view(user).get("balance"));
    assertEquals(2L,wallet.notifications(user).get("unreadCount"));
    assertEquals(0L,wallet.notifications("customer-2").get("unreadCount"));
    wallet.markRead(user,id);
    assertEquals(1L,wallet.notifications(user).get("unreadCount"));
    wallet.markRead(user,null);
    assertEquals(0L,wallet.notifications(user).get("unreadCount"));
    assertEquals("PAID",billing.invoice(invoice).get("status"));
    assertEquals(1,billing.attempts(invoice).size());
  }

  @Test @Transactional
  void blocksOtherUsersAndInsufficientFunds() {
    String invoice=invoice("828","station-1");
    assertThrows(Api.Error.class,()->wallet.pay("customer-2",invoice));
    assertThrows(Api.Error.class,()->wallet.pay("customer-1",invoice));
    assertEquals("UNPAID",billing.invoice(invoice).get("status"));
  }
}
