package vn.tramsac.billing;

import java.time.*;
import java.util.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import static vn.tramsac.billing.BillingService.column;

@Service
class WalletService {
  private final JdbcTemplate db;
  private final BillingService billing;
  WalletService(JdbcTemplate db, BillingService billing) {
    this.db=db;
    this.billing=billing;
  }

  private long lock(String user) {
    db.update("INSERT INTO wallets(customer_id) VALUES(?) ON DUPLICATE KEY UPDATE customer_id=customer_id",user);
    return db.queryForObject("SELECT balance FROM wallets WHERE customer_id=? FOR UPDATE",Long.class,user);
  }

  @Transactional
  public Map<String,Object> view(String user) {
    long balance=lock(user);
    var items=db.query("SELECT * FROM wallet_entries WHERE customer_id=? ORDER BY created_at DESC LIMIT 50",
      (r,n)->Map.of("id",r.getString("entry_id"),"amount",r.getLong("amount"),
        "status",r.getString("status"),"createdAt",r.getLong("created_at"),
        "invoiceId",Objects.toString(r.getString("invoice_id"),"")),user);
    return Map.of("balance",balance,"items",items);
  }

  @Transactional
  public Map<String,Object> topup(String user,String key,Map<String,Object> body) {
    String amount=String.valueOf(body.get("amount"));
    if(key.isBlank() || key.length()>128 || !Set.of("20000","50000","100000","200000").contains(amount))
      throw Api.invalid();
    lock(user);
    String hash=BillingService.hash(user+"\n"+key);
    var prior=billing.row("SELECT * FROM wallet_entries WHERE request_hash=?",hash);
    if(prior!=null) {
      if(!amount.equals(column(prior,"amount"))) throw Api.invalid();
      return Map.of("id",column(prior,"entry_id"));
    }
    var pending=billing.row("SELECT entry_id FROM wallet_entries WHERE customer_id=? AND amount=? AND status='PENDING'",user,amount);
    if(pending!=null) return Map.of("id",column(pending,"entry_id"));
    String id="wallet-"+UUID.randomUUID();
    db.update("INSERT INTO wallet_entries(entry_id,customer_id,amount,status,created_at,request_hash) VALUES(?,?,?,'PENDING',?,?)",
      id,user,Long.parseLong(amount),System.currentTimeMillis(),hash);
    return Map.of("id",id);
  }

  private static void notifyWallet(JdbcTemplate db,String id,String user) {
    db.update("INSERT INTO wallet_notifications(entry_id,customer_id,notified_at) VALUES(?,?,?)",
        id,user,System.currentTimeMillis());
  }

  @Transactional(readOnly=true)
  public Map<String,Object> notifications(String user) {
    var format=java.text.NumberFormat.getIntegerInstance(Locale.forLanguageTag("vi-VN"));
    var items=db.query("""
        SELECT n.entry_id,n.notified_at,n.is_read,e.amount,e.status
        FROM wallet_notifications n JOIN wallet_entries e ON e.entry_id=n.entry_id
        WHERE n.customer_id=? ORDER BY n.notified_at DESC,n.entry_id DESC LIMIT 50
        """, (r,i)->{
      long amount=r.getLong("amount");
      String value=format.format(Math.abs(amount))+" ₫";
      boolean failed="FAILED".equals(r.getString("status"));
      return Map.of("notificationId","wallet:"+r.getString("entry_id"),
          "kind",failed?"WALLET_TOPUP_FAILED":amount>0?"WALLET_TOPUP":"WALLET_PAYMENT",
          "severity",failed?"WARNING":"SUCCESS",
          "title",failed?"Nạp tiền không thành công":amount>0?"Nạp tiền thành công":"Đã thanh toán bằng ví",
          "message",failed?"Khoản nạp "+value+" chưa được cộng vào ví. Bạn có thể thử lại."
              :amount>0?"Đã cộng "+value+" vào ví qua Stripe.":"Đã trừ "+value+" từ ví để thanh toán phiên sạc.",
          "createdAt",Instant.ofEpochMilli(r.getLong("notified_at")).toString(),
          "isRead",r.getBoolean("is_read"));
    },user);
    return Map.of("items",items,"unreadCount",db.queryForObject(
        "SELECT COUNT(*) FROM wallet_notifications WHERE customer_id=? AND is_read=FALSE",Long.class,user));
  }

  public Map<String,Object> markRead(String user,String id) {
    if(id==null) db.update("UPDATE wallet_notifications SET is_read=TRUE WHERE customer_id=? AND is_read=FALSE",user);
    else if(db.update("UPDATE wallet_notifications SET is_read=TRUE WHERE customer_id=? AND entry_id=?",user,id)==0)
      throw Api.absent();
    return Map.of("isRead",true);
  }

  // Invoked inside the signed payment result transaction, including webhook retries.
  static Api.Result credit(JdbcTemplate db,Map<String,Object> proof) {
    String id=(String)proof.get("attemptId");
    var entries=db.queryForList("SELECT * FROM wallet_entries WHERE entry_id=? FOR UPDATE",id);
    if(entries.isEmpty()) throw Api.absent();
    var entry=entries.getFirst();
    long amount=Long.parseLong(column(entry,"amount"));
    if(amount<=0 || !id.equals(proof.get("invoiceId")) || !"VND".equals(proof.get("currency"))
        || !Long.toString(amount).equals(proof.get("amountVnd"))) throw Api.invalid();
    String status=(String)proof.get("outcome");
    if(!"UNKNOWN".equals(status)){
      if("PENDING".equals(column(entry,"status"))){
        db.update("UPDATE wallet_entries SET status=?,payment_ref=? WHERE entry_id=?",status,proof.get("paymentRef"),id);
        notifyWallet(db,id,column(entry,"customer_id"));
        if("SUCCEEDED".equals(status))
          db.update("UPDATE wallets SET balance=balance+? WHERE customer_id=?",amount,column(entry,"customer_id"));
      } else if(!status.equals(column(entry,"status")) || !proof.get("paymentRef").equals(column(entry,"payment_ref")))
        return Api.conflict("PAYMENT_CONFLICT","Kết quả nạp tiền không khớp");
    }
    return Api.ok(200,Map.of("accepted",true));
  }

  @Transactional
  public Map<String,Object> pay(String user,String id) {
    var inv=billing.row("SELECT * FROM invoices WHERE invoice_id=? FOR UPDATE",id);
    if(inv==null || !user.equals(column(inv,"customer_id"))) throw Api.absent();
    if(billing.row("SELECT entry_id FROM wallet_entries WHERE invoice_id=?",id)!=null)
      return Map.of("status","PAID");
    if(!"UNPAID".equals(column(inv,"status")) || BillingService.flag(inv,"needs_review")
        || billing.row("SELECT attempt_id FROM payment_attempts WHERE open_invoice_id=?",id)!=null)
      throw new Api.Error(409,"NOT_PAYABLE","Phiếu đã thanh toán hoặc đang được xử lý.");
    long amount=Long.parseLong(column(inv,"total_vnd"));
    if(amount<=0 || lock(user)<amount)
      throw new Api.Error(409,"LOW_BALANCE","Số dư không đủ. Vui lòng nạp thêm vào ví.");
    String attempt=UUID.randomUUID().toString(), ref="wallet-"+attempt;
    String now=Instant.now().toString();
    db.update("UPDATE wallets SET balance=balance-? WHERE customer_id=?",amount,user);
    db.update("INSERT INTO wallet_entries(entry_id,customer_id,amount,status,created_at,invoice_id) VALUES(?,?,?,'SUCCEEDED',?,?)",
      attempt,user,-amount,System.currentTimeMillis(),id);
    db.update("INSERT INTO payment_attempts(attempt_id,invoice_id,status,payment_ref,created_at,verified_at) VALUES(?,?,'SUCCEEDED',?,?,?)",attempt,id,ref,now,now);
    db.update("INSERT INTO payment_ref_guards(payment_ref,invoice_id) VALUES(?,?)",ref,id);
    db.update("INSERT INTO collections(invoice_id,attempt_id,payment_ref,amount_vnd,collected_at,recorded_success_at,recording_basis) VALUES(?,?,?,?,?,?,'CURRENT_VERIFIED')",
      id,attempt,ref,Long.toString(amount),now,LocalDateTime.now(ZoneOffset.UTC));
    db.update("UPDATE invoices SET status='PAID',version=version+1 WHERE invoice_id=?",id);
    notifyWallet(db,attempt,user);
    return Map.of("status","PAID");
  }
}
