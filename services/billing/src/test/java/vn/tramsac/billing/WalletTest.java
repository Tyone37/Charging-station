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
    wallet.configure(user,Map.of("action","activate","terms",true,"newPin","593681"));
    var body=Map.<String,Object>of("amount",20000);
    String id=(String)wallet.topup(user,scope,body).get("id");
    assertEquals(id,wallet.topup(user,scope,body).get("id"));
    assertEquals(9980000L,wallet.view(user).get("topupRemaining"));
    assertEquals(0L,wallet.view(user).get("balance"));
    assertEquals(0L,wallet.notifications(user).get("unreadCount"));
    String path="/internal/v1/payment-results", sent=Instant.now().toString();
    String raw=json.writeValueAsString(Map.of("attemptId",id,"invoiceId",id,"amountVnd","20000",
      "currency","VND","eventId",scope,"paymentRef","stripe-"+scope,"outcome","SUCCEEDED","occurredAt",sent));
    for(int i=0;i<2;i++) evidence.apply("payment",sent,sign(sent,"POST",path,raw),"POST",path,raw);
    assertEquals(20000L,wallet.view(user).get("balance"));
    assertEquals(9980000L,wallet.view(user).get("topupRemaining"));
    wallet.pay(user,invoice,"593681");
    wallet.pay(user,invoice,"593681");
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
  void activationAndLockout() {
    String user=scope;
    assertEquals("NOT_ACTIVATED",wallet.view(user).get("state"));
    assertEquals(0,db.queryForObject("SELECT count(*) FROM wallets WHERE customer_id=?",Integer.class,user));
    assertThrows(Api.Error.class,()->wallet.topup(user,scope,Map.of("amount",25000)));
    wallet.configure(user,Map.of("action","activate","terms",true,"newPin","593681"));
    assertThrows(Api.Error.class,()->wallet.topup(user,scope,Map.of("amount",19999)));
    assertNotNull(wallet.topup(user,scope,Map.of("amount",37000)).get("id"));
    for(int n=0;n<5;n++) assertThrows(WalletService.PinFailure.class,()->wallet.configure(user,Map.of("action","lock","pin","593680")));
    assertEquals("LOCKED",wallet.view(user).get("state"));
    assertThrows(Api.Error.class,()->wallet.topup(user,scope,Map.of("amount",37000)));
    wallet.configure(user,Map.of("action","reset","newPin","593680"));
    assertEquals("ACTIVE",wallet.view(user).get("state"));
  }

  @Test @Transactional
  void refundReservesAcrossOriginalChargesAndCannotBeSpentTwice() {
    String user=scope;
    wallet.configure(user,Map.of("action","activate","terms",true,"newPin","593681"));
    for(int n=0;n<2;n++){
      String id=(String)wallet.topup(user,scope+n,Map.of("amount",20000)).get("id");
      WalletService.credit(db,Map.of("invoiceId",id,"attemptId",id,"currency","VND","amountVnd","20000",
        "paymentRef","stripe-"+id,"outcome","SUCCEEDED"));
    }
    var args=Map.<String,Object>of("amount",33000,"pin","593681");
    assertEquals(wallet.refund(user,"r",args),wallet.refund(user,"r",args));
    assertEquals(7000L,wallet.view(user).get("balance"));
    assertEquals(33000L,wallet.view(user).get("held"));
    assertThrows(Api.Error.class,()->wallet.refund(user,"next",args));
  }

  @Test @Transactional
  void batchRequiresExactDebtsAndOnePinAndNeverPaysPartially() {
    String user=scope, pin="593681";
    wallet.configure(user,Map.of("action","activate","terms",true,"newPin",pin));
    String first=invoice("15000","station-1"),second=invoice("7000","station-1");
    db.update("UPDATE invoices SET customer_id=? WHERE invoice_id=?",user,first);
    String old=(String)wallet.view(user).get("debtToken");
    db.update("UPDATE invoices SET customer_id=? WHERE invoice_id=?",user,second);
    String token=(String)wallet.view(user).get("debtToken");
    db.update("UPDATE wallets SET balance=20000 WHERE customer_id=?",user);
    assertEquals("DEBT_CHANGED",assertThrows(Api.Error.class,()->wallet.payAll(user,old,pin)).code);
    assertEquals("LOW_BALANCE",assertThrows(Api.Error.class,()->wallet.payAll(user,token,pin)).code);
    assertEquals(20000L,wallet.view(user).get("balance"));
    assertEquals(2,wallet.debts(user).size());
    db.update("UPDATE wallets SET balance=25000 WHERE customer_id=?",user);
    db.update("UPDATE invoices SET needs_review=TRUE WHERE invoice_id=?",second);
    assertEquals("NOT_PAYABLE",assertThrows(Api.Error.class,()->wallet.payAll(user,token,pin)).code);
    assertEquals(2,wallet.debts(user).size());
    db.update("UPDATE invoices SET needs_review=FALSE WHERE invoice_id=?",second);
    assertThrows(WalletService.PinFailure.class,()->wallet.payAll(user,token,"563981"));
    assertEquals(25000L,wallet.view(user).get("balance"));
    var result=wallet.payAll(user,token,pin);
    assertEquals(22000L,result.get("amount"));
    assertEquals(result,wallet.payAll(user,token,pin));
    assertEquals(3000L,wallet.view(user).get("balance"));
    assertTrue(wallet.debts(user).isEmpty());
    assertEquals(1,billing.attempts(first).size());
    assertEquals(1,billing.attempts(second).size());
  }

  @Test @Transactional
  void reopenKeepsHistoryRequiresDifferentPinAndKeepsSuspension() {
    String user=scope, old="593681", next="935826";
    var reopen=Map.<String,Object>of("action","reactivate","terms",true,"newPin",next);
    assertThrows(Api.Error.class,()->wallet.configure(user,reopen));
    wallet.configure(user,Map.of("action","activate","terms",true,"newPin",old));
    String top=(String)wallet.topup(user,scope,Map.of("amount",20000)).get("id");
    WalletService.credit(db,Map.of("invoiceId",top,"attemptId",top,"amountVnd","20000",
      "paymentRef","stripe-"+scope,"currency","VND","outcome","FAILED"));
    var history=wallet.view(user).get("items");
    wallet.configure(user,Map.of("action","close","pin",old));
    for(var invalid:List.of(Map.of("action","reactivate","terms",true,"newPin",old),
        Map.of("action","reactivate","terms",false,"newPin",next),
        Map.of("action","reactivate","terms",true,"newPin","123456"),
        Map.of("action","unlock"),Map.of("action","reset","newPin",next))) {
      assertThrows(Api.Error.class,()->wallet.configure(user,new HashMap<>(invalid)));
      assertEquals("CLOSED",wallet.view(user).get("state"));
    }
    wallet.configure(user,reopen);
    assertEquals(history,wallet.view(user).get("items"));
    assertEquals(0L,wallet.view(user).get("balance"));
    assertEquals("ACTIVE",wallet.view(user).get("state"));
    assertThrows(Api.Error.class,()->wallet.configure(user,reopen));
    assertThrows(WalletService.PinFailure.class,()->wallet.configure(user,Map.of("action","lock","pin",old)));
    wallet.configure(user,Map.of("action","lock","pin",next));
    assertThrows(Api.Error.class,()->wallet.configure(user,reopen));
    wallet.configure(user,Map.of("action","unlock"));
    wallet.moderate("admin",Map.of("user",user,"suspend",true,"reason","test"),false);
    assertThrows(Api.Error.class,()->wallet.configure(user,reopen));
    assertEquals("SUSPENDED",wallet.view(user).get("state"));
    assertEquals(2L,wallet.notifications(user).get("unreadCount"));
    assertEquals(1,db.queryForObject("SELECT COUNT(*) FROM wallet_audit_logs WHERE customer_id=? AND action_type='reactivate'",Integer.class,user));
  }

  @Test @Transactional
  void blocksOtherUsersAndInsufficientFunds() {
    String invoice=invoice("828","station-1");
    assertThrows(Api.Error.class,()->wallet.pay("customer-2",invoice,"593681"));
    assertThrows(Api.Error.class,()->wallet.pay("customer-1",invoice,"593681"));
    assertEquals("UNPAID",billing.invoice(invoice).get("status"));
  }
}
