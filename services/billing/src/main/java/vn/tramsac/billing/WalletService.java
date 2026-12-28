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

  static final class PinFailure extends Api.Error {
    PinFailure(String msg) { super(403,"PIN_INVALID",msg); }
  }

  private void audit(String actor,String user,String action,String reason) {
    db.update("INSERT INTO wallet_audit_logs VALUES(?,?,?,?,?,?)",
        UUID.randomUUID().toString(),actor,user,action,reason,System.currentTimeMillis());
  }

  private long balance(String user, boolean lock) {
    var row=billing.row("SELECT balance FROM wallets WHERE customer_id=?"+(lock?" FOR UPDATE":""),user);
    return row==null?0:Long.parseLong(column(row,"balance"));
  }

  private long held(String user) {
    return db.queryForObject("SELECT COALESCE(SUM(-amount),0) FROM wallet_entries WHERE customer_id=? AND amount<0 AND status='PROCESSING'",Long.class,user);
  }

  private String stateOf(Map<String,Object> row) {
    if(row==null) return "NOT_ACTIVATED";
    String state=column(row,"state");
    if(state.equals("ACTIVE") && Long.parseLong(column(row,"blocked_until"))>System.currentTimeMillis()) return "LOCKED";
    return state;
  }

  private Map<String,Object> security(String user) {
    return billing.row("SELECT * FROM wallet_security WHERE customer_id=? FOR UPDATE",user);
  }

  private void active(String user,String pin,boolean verify) {
    var row=security(user);
    String state=stateOf(row);
    if(!"ACTIVE".equals(state))
      throw new Api.Error(409,"WALLET_INACTIVE",state.equals("LOCKED")?"Ví đang tạm khóa. Vui lòng thử lại sau 15 phút.":"Hãy kích hoạt hoặc mở khóa ví trước khi giao dịch.");
    if(!verify) return;
    if(!WalletPin.matches(pin,column(row,"pin_hash"))) {
      int failures=Integer.parseInt(column(row,"failures"))+1;
      boolean locked=failures>=5;
      db.update("UPDATE wallet_security SET failures=?,blocked_until=? WHERE customer_id=?",
          locked?0:failures,locked?System.currentTimeMillis()+900000:0,user);
      audit(user,user,locked?"PIN_LOCK":"PIN_FAILED","");
      throw new PinFailure(locked?"Đã khóa ví 15 phút do nhập sai PIN 5 lần.":"PIN không đúng. Còn "+(5-failures)+" lần thử.");
    }
    db.update("UPDATE wallet_security SET failures=0,blocked_until=0 WHERE customer_id=?",user);
  }

  @Transactional(noRollbackFor=PinFailure.class)
  public Map<String,Object> configure(String user,Map<String,Object> body) {
    String action=String.valueOf(body.get("action"));
    if(action.equals("activate"))
      db.update("INSERT INTO wallets(customer_id) VALUES(?) ON DUPLICATE KEY UPDATE customer_id=customer_id",user);
    long total=balance(user,true);
    var row=security(user);
    String state=stateOf(row);
    if(state.equals("SUSPENDED") || (state.equals("CLOSED") && !action.equals("reactivate")))
      throw new Api.Error(409,"WALLET_DISABLED","Ví đã đóng hoặc bị đình chỉ.");
    switch(action) {
      case "activate" -> {
        if(row!=null || !Boolean.TRUE.equals(body.get("terms"))) throw Api.invalid();
        db.update("INSERT INTO wallet_security(customer_id,state,pin_hash,activated_at) VALUES(?,'ACTIVE',?,?)",
          user,WalletPin.encode(String.valueOf(body.get("newPin"))),System.currentTimeMillis());
      }
      case "reactivate" -> {
        if(!state.equals("CLOSED"))
          throw new Api.Error(409,"WALLET_NOT_CLOSED","Chỉ có thể kích hoạt lại ví đã đóng.");
        if(!Boolean.TRUE.equals(body.get("terms")) || !(body.get("newPin") instanceof String pin))
          throw Api.invalid();
        if(WalletPin.matches(pin,column(row,"pin_hash")))
          throw new Api.Error(400,"PIN_REUSED","Hãy chọn PIN khác với PIN trước khi đóng ví.");
        long now=System.currentTimeMillis();
        db.update("UPDATE wallet_security SET state='ACTIVE',pin_hash=?,failures=0,blocked_until=0,activated_at=? WHERE customer_id=?",
          WalletPin.encode(pin),now,user);
        db.update("INSERT INTO wallet_security_notifications(id,customer_id,notified_at) VALUES(?,?,?)",
          UUID.randomUUID().toString(),user,now);
      }
      case "reset","change" -> {
        if(row==null || state.equals("FROZEN")) throw Api.invalid();
        if(action.equals("change")) active(user,String.valueOf(body.get("pin")),true);
        db.update("UPDATE wallet_security SET pin_hash=?,failures=0,blocked_until=0 WHERE customer_id=?",
          WalletPin.encode(String.valueOf(body.get("newPin"))),user);
      }
      case "unlock" -> {
        if(!state.equals("FROZEN")) throw Api.invalid();
        db.update("UPDATE wallet_security SET state='ACTIVE' WHERE customer_id=?",user);
      }
      case "lock","close" -> {
        active(user,String.valueOf(body.get("pin")),true);
        if(action.equals("close") && (total!=0 || !debts(user).isEmpty() ||
            billing.row("SELECT 1 FROM wallet_entries WHERE customer_id=? AND status IN ('PROCESSING','PENDING') LIMIT 1",user)!=null))
          throw new Api.Error(409,"WALLET_BUSY","Chỉ đóng ví khi số dư bằng 0, không còn nợ hoặc giao dịch chờ.");
        if(action.equals("close")) {
          var zone=ZoneId.of("Asia/Ho_Chi_Minh");
          long midnight=LocalDate.now(zone).atStartOfDay(zone).toInstant().toEpochMilli();
          if(db.queryForObject("SELECT COUNT(*) FROM wallet_audit_logs WHERE customer_id=? AND action_type='close' AND recorded>=?",
              Long.class,user,midnight)>=3)
            throw new Api.Error(429,"WALLET_CLOSE_LIMIT","Bạn đã đóng ví 3 lần hôm nay. Hãy thử lại vào ngày mai.");
        }
        db.update("UPDATE wallet_security SET state=? WHERE customer_id=?",action.equals("close")?"CLOSED":"FROZEN",user);
      }
      default -> throw Api.invalid();
    }
    audit(user,user,action,"");
    return Map.of("ok",true);
  }

  List<Map<String,Object>> debts(String user) {
    return db.query("SELECT * FROM invoices WHERE customer_id=? AND status='UNPAID' ORDER BY created_at",
      (r,i)->Map.<String,Object>of("id",r.getString("invoice_id"),"amount",r.getLong("total_vnd"),
        "sessionId",r.getString("session_id"),"createdAt",r.getString("created_at")),user);
  }

  private String debtToken(String user,List<Map<String,Object>> due) {
    var parts=due.stream().map(d->d.get("id")+":"+d.get("amount")).sorted().toList();
    return BillingService.hash(user+"|"+String.join("|",parts));
  }

  private long topupRemaining(String user,long total) {
    long midnight=LocalDate.now(ZoneId.of("Asia/Ho_Chi_Minh")).atStartOfDay(ZoneId.of("Asia/Ho_Chi_Minh")).toInstant().toEpochMilli();
    long day=db.queryForObject("SELECT COALESCE(SUM(amount),0) FROM wallet_entries WHERE customer_id=? AND amount>0 AND status IN ('SUCCEEDED','PENDING') AND created_at>=?",Long.class,user,midnight);
    long incoming=db.queryForObject("SELECT COALESCE(SUM(amount),0) FROM wallet_entries WHERE customer_id=? AND amount>0 AND status='PENDING'",Long.class,user);
    long room=Math.min(10000000-day,20000000-total-incoming);
    return Math.max(0,room/1000*1000);
  }

  @Transactional
  public Map<String,Object> view(String user) {
    long total=balance(user,true), reserved=held(user);
    var sec=billing.row("SELECT * FROM wallet_security WHERE customer_id=?",user);
    var items=db.query("SELECT e.*,a.original_id,a.provider_id FROM wallet_entries e LEFT JOIN wallet_refund_allocations a ON a.entry_id=e.entry_id WHERE e.customer_id=? ORDER BY e.created_at DESC,e.entry_id",
      (r,n)->Map.of("id",r.getString("entry_id"),"amount",r.getLong("amount"),
        "status",r.getString("status"),"createdAt",r.getLong("created_at"),
        "originalId",Objects.toString(r.getString("original_id"),""),
        "reference",Objects.toString(r.getString("provider_id"),Objects.toString(r.getString("payment_ref"),"")),
        "invoiceId",Objects.toString(r.getString("invoice_id"),"")),user);
    var due=debts(user);
    return Map.of("debtToken",debtToken(user,due),"balance",total-reserved,"total",total,"held",reserved,
      "topupRemaining",topupRemaining(user,total),"state",stateOf(sec),"debts",due,"items",items,
      "refundable",Math.min(total-reserved,sources(user).stream().mapToLong(Source::remaining).sum()));
  }

  @Transactional
  public Map<String,Object> topup(String user,String key,Map<String,Object> body) {
    String amount=String.valueOf(body.get("amount"));
    if(key.isBlank() || key.length()>128 || !amount.matches("[1-9][0-9]{4,6}")) throw Api.invalid();
    long value=Long.parseLong(amount);
    if(value<20000 || value>5000000 || value%1000!=0)
      throw new Api.Error(400,"TOPUP_LIMIT","Nạp từ 20.000 đến 5.000.000 ₫, theo bội số 1.000 ₫.");
    long total=balance(user,true);
    active(user,"",false);
    String hash=BillingService.hash(user+"\n"+key);
    var prior=billing.row("SELECT * FROM wallet_entries WHERE request_hash=?",hash);
    if(prior!=null) {
      if(!amount.equals(column(prior,"amount"))) throw Api.invalid();
      return Map.of("id",column(prior,"entry_id"));
    }
    var pending=billing.row("SELECT entry_id FROM wallet_entries WHERE customer_id=? AND amount=? AND status='PENDING'",user,amount);
    if(pending!=null) return Map.of("id",column(pending,"entry_id"));
    if(value>topupRemaining(user,total))
      throw new Api.Error(409,"TOPUP_LIMIT","Vượt hạn mức 10 triệu/ngày hoặc số dư tối đa 20 triệu, gồm cả khoản đang chờ.");
    String id="wallet-"+UUID.randomUUID();
    db.update("INSERT INTO wallet_entries(entry_id,customer_id,amount,status,created_at,request_hash) VALUES(?,?,?,'PENDING',?,?)",
      id,user,Long.parseLong(amount),System.currentTimeMillis(),hash);
    return Map.of("id",id);
  }

  record Source(String id,long remaining) {}
  private List<Source> sources(String user) {
    return db.query("""
      SELECT e.entry_id,e.amount+COALESCE((SELECT SUM(r.amount)
        FROM wallet_refund_allocations a JOIN wallet_entries r ON r.entry_id=a.entry_id
        WHERE a.original_id=e.entry_id AND r.status IN ('PROCESSING','SUCCEEDED')),0) AS available
      FROM wallet_entries e WHERE e.customer_id=? AND e.amount>0 AND e.status='SUCCEEDED'
      AND e.payment_ref LIKE 'stripe-%' ORDER BY e.created_at DESC,e.entry_id
      """,(r,i)->new Source(r.getString(1),r.getLong(2)),user);
  }

  @Transactional(noRollbackFor=PinFailure.class)
  public Map<String,Object> refund(String user,String key,Map<String,Object> body) {
    if(key.isBlank() || key.length()>128 || !String.valueOf(body.get("amount")).matches("[1-9][0-9]{0,7}")) throw Api.invalid();
    long amount=Long.parseLong(body.get("amount").toString());
    String request=BillingService.hash("refund:"+user+":"+key);
    long available=balance(user,true)-held(user);
    var prior=billing.row("SELECT amount FROM wallet_refunds WHERE request_id=?",request);
    if(prior!=null) {
      if(!Long.toString(amount).equals(column(prior,"amount"))) throw Api.invalid();
      return Map.of("requestId",request);
    }
    active(user,String.valueOf(body.get("pin")),true);
    if(!debts(user).isEmpty() || amount>available)
      throw new Api.Error(409,"REFUND_BLOCKED","Vui lòng kiểm tra công nợ và số dư khả dụng.");
    long now=System.currentTimeMillis(),left=amount;
    db.update("INSERT INTO wallet_refunds VALUES(?,?,?,?)",request,user,amount,now);
    for(var source:sources(user)) {
      long part=Math.min(left,source.remaining());
      if(part<=0) continue;
      String id="refund-"+UUID.randomUUID();
      db.update("INSERT INTO wallet_entries(entry_id,customer_id,amount,status,created_at) VALUES(?,?,?,'PROCESSING',?)",id,user,-part,now);
      db.update("INSERT INTO wallet_refund_allocations(entry_id,request_id,original_id) VALUES(?,?,?)",id,request,source.id());
      left-=part;
      if(left==0) break;
    }
    if(left!=0) throw new Api.Error(409,"REFUND_LIMIT","Vượt số tiền có thể hoàn về thẻ gốc.");
    audit(user,user,"REFUND",request);
    return Map.of("requestId",request);
  }

  @Transactional(readOnly=true)
  public Map<String,Object> admin() {
    var users=db.queryForList("""
      SELECT w.customer_id,w.balance,s.state,s.blocked_until,
      w.balance-COALESCE((SELECT SUM(e.amount) FROM wallet_entries e WHERE e.customer_id=w.customer_id AND e.status='SUCCEEDED'),0) AS discrepancy
      FROM wallets w LEFT JOIN wallet_security s ON w.customer_id=s.customer_id
      """);
    return Map.of("users",users,"entries",db.queryForList("""
      SELECT e.entry_id,e.customer_id,e.amount,e.status,e.payment_ref,e.created_at,a.original_id,a.provider_id
      FROM wallet_entries e LEFT JOIN wallet_refund_allocations a ON e.entry_id=a.entry_id ORDER BY e.created_at DESC
      """),"debts",db.queryForList("SELECT customer_id,invoice_id,total_vnd,created_at FROM invoices WHERE status='UNPAID'"),
      "logs",db.queryForList("SELECT * FROM wallet_audit_logs ORDER BY recorded DESC LIMIT 500"),
      "minutes",db.queryForObject("SELECT minutes_list FROM wallet_policy WHERE id=1",String.class));
  }

  @Transactional
  public Map<String,Object> moderate(String actor,Map<String,Object> body,boolean policy) {
    if(policy) {
      String minutes=String.valueOf(body.get("minutes"));
      if(!minutes.matches("[1-9][0-9]{0,5}(,[1-9][0-9]{0,5}){0,4}")) throw Api.invalid();
      db.update("UPDATE wallet_policy SET minutes_list=? WHERE id=1",minutes);
      audit(actor,"*","REMINDERS",minutes);
    } else {
      String user=String.valueOf(body.get("user")),reason=Objects.toString(body.get("reason"),"").strip();
      if(reason.isBlank() || reason.length()>256 || !(body.get("suspend") instanceof Boolean suspend)) throw Api.invalid();
      String before=suspend?"ACTIVE":"SUSPENDED",after=suspend?"SUSPENDED":"ACTIVE";
      if(db.update("UPDATE wallet_security SET state=? WHERE customer_id=? AND state=?",after,user,before)!=1) throw Api.invalid();
      audit(actor,user,after,reason);
    }
    return Map.of("ok",true);
  }

  static void notifyWallet(JdbcTemplate db,String id,String user) {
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
      if(r.getString("entry_id").startsWith("refund-")) {
        boolean ok=r.getString("status").equals("SUCCEEDED");
        return Map.<String,Object>of("notificationId","wallet:"+r.getString("entry_id"),
          "kind","WALLET_REFUND","severity",ok?"SUCCESS":"WARNING",
          "title",ok?"Đã hoàn tiền về thẻ":"Hoàn tiền không thành công",
          "message",value+(ok?" đã được Stripe xác nhận hoàn.":" đã được giải tỏa trong ví."),
          "createdAt",Instant.ofEpochMilli(r.getLong("notified_at")).toString(),"isRead",r.getBoolean("is_read"));
      }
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
    items.addAll(db.query("""
      SELECT n.*,i.session_id,i.total_vnd,i.created_at FROM wallet_reminders n JOIN invoices i ON i.invoice_id=n.invoice_id
      WHERE n.customer_id=? AND i.status='UNPAID' ORDER BY n.notified_at DESC LIMIT 50
      """,(r,n)->Map.<String,Object>of("notificationId","wallet:"+r.getString("reminder_id"),
        "kind","WALLET_DEBT","severity","WARNING","title",
        Instant.parse(r.getString("created_at")).plus(Duration.ofDays(3)).isAfter(Instant.now())?
          "Hóa đơn chưa thanh toán":"Công nợ quá hạn 3 ngày",
        "message","Vui lòng thanh toán "+format.format(r.getLong("total_vnd"))+" ₫ trước lượt sạc tiếp theo.",
        "sessionId",r.getString("session_id"),"createdAt",Instant.ofEpochMilli(r.getLong("notified_at")).toString(),
        "isRead",r.getBoolean("is_read")),user));
    long due=db.queryForObject("SELECT COUNT(*) FROM wallet_reminders n JOIN invoices i ON i.invoice_id=n.invoice_id WHERE n.customer_id=? AND i.status='UNPAID' AND n.is_read=FALSE",Long.class,user);
    items.addAll(db.query("SELECT * FROM wallet_security_notifications WHERE customer_id=? ORDER BY notified_at DESC LIMIT 50",
      (r,n)->Map.<String,Object>of("notificationId","wallet:"+r.getString("id"),
        "kind","WALLET_REACTIVATED","severity","INFO","title","Ví đã được kích hoạt lại",
        "message","PIN mới đã được thiết lập. Nếu bạn không thực hiện, hãy khóa ví và đổi mật khẩu tài khoản.",
        "createdAt",Instant.ofEpochMilli(r.getLong("notified_at")).toString(),"isRead",r.getBoolean("is_read")),user));
    due+=db.queryForObject("SELECT COUNT(*) FROM wallet_security_notifications WHERE customer_id=? AND is_read=FALSE",Long.class,user);
    return Map.of("items",items,"unreadCount",due+db.queryForObject(
        "SELECT COUNT(*) FROM wallet_notifications WHERE customer_id=? AND is_read=FALSE",Long.class,user));
  }

  public Map<String,Object> markRead(String user,String id) {
    if(id==null) db.update("UPDATE wallet_security_notifications SET is_read=TRUE WHERE customer_id=?",user);
    else if(db.update("UPDATE wallet_security_notifications SET is_read=TRUE WHERE customer_id=? AND id=?",user,id)>0)
      return Map.of("isRead",true);
    if(id==null) db.update("UPDATE wallet_reminders SET is_read=TRUE WHERE customer_id=?",user);
    else if(db.update("UPDATE wallet_reminders SET is_read=TRUE WHERE customer_id=? AND reminder_id=?",user,id)>0) return Map.of("isRead",true);
    if(id==null) db.update("UPDATE wallet_notifications SET is_read=TRUE WHERE customer_id=? AND is_read=FALSE",user);
    else if(db.update("UPDATE wallet_notifications SET is_read=TRUE WHERE customer_id=? AND entry_id=?",user,id)==0)
      throw Api.absent();
    return Map.of("isRead",true);
  }

  public Map<String,Object> deleteNotification(String user,String id) {
    if(db.update("DELETE FROM wallet_security_notifications WHERE customer_id=? AND id=?",user,id)>0)
      return Map.of("deleted",true);
    if(db.update("DELETE FROM wallet_reminders WHERE customer_id=? AND reminder_id=?",user,id)>0)
      return Map.of("deleted",true);
    if(db.update("DELETE FROM wallet_notifications WHERE customer_id=? AND entry_id=?",user,id)>0)
      return Map.of("deleted",true);
    throw Api.absent();
  }

  public Map<String,Object> clearNotifications(String user,boolean all) {
    String filter=all?"":" AND is_read=TRUE";
    db.update("DELETE FROM wallet_security_notifications WHERE customer_id=?"+filter,user);
    db.update("DELETE FROM wallet_reminders WHERE customer_id=?"+filter,user);
    db.update("DELETE FROM wallet_notifications WHERE customer_id=?"+filter,user);
    return Map.of("cleared",true);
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

  // The receipt identifies the exact set of invoices and amounts shown before PIN entry.
  @Transactional(noRollbackFor=PinFailure.class)
  public Map<String,Object> payAll(String user,String token,String pin) {
    if(!token.matches("[a-f0-9]{64}")) throw Api.invalid();
    var due=debts(user);
    var locked=new ArrayList<Map<String,Object>>();
    // Follow the same invoice -> wallet lock order as individual payments.
    for(String id:due.stream().map(d->d.get("id").toString()).sorted().toList())
      locked.add(billing.row("SELECT * FROM invoices WHERE invoice_id=? AND customer_id=? FOR UPDATE",id,user));
    long available=balance(user,true)-held(user);
    var receipt=billing.row("SELECT * FROM wallet_batches WHERE batch_id=? AND customer_id=? FOR UPDATE",token,user);
    if(receipt!=null) return Map.of("status","PAID","amount",Long.parseLong(column(receipt,"amount")),
        "count",Integer.parseInt(column(receipt,"invoice_count")));
    if(due.isEmpty() || !token.equals(debtToken(user,due)))
      throw new Api.Error(409,"DEBT_CHANGED","Danh sách hóa đơn đã thay đổi. Hãy làm mới ví.");
    long total=0;
    for(var inv:locked) {
      if(inv==null || !"UNPAID".equals(column(inv,"status")) || BillingService.flag(inv,"needs_review")
          || billing.row("SELECT attempt_id FROM payment_attempts WHERE open_invoice_id=?",column(inv,"invoice_id"))!=null)
        throw new Api.Error(409,"NOT_PAYABLE","Có hóa đơn đã thay đổi, đang xử lý hoặc cần kiểm tra. Chưa trừ tiền ví.");
      long amount=Long.parseLong(column(inv,"total_vnd"));
      if(amount<=0) throw Api.invalid();
      total=Math.addExact(total,amount);
    }
    if(total!=due.stream().mapToLong(d->(Long)d.get("amount")).sum())
      throw new Api.Error(409,"DEBT_CHANGED","Số tiền đã thay đổi. Hãy làm mới ví.");
    active(user,pin,true);
    if(available<total) throw new Api.Error(409,"LOW_BALANCE","Số dư đã thay đổi. Hãy làm mới ví để nạp phần còn thiếu.");
    db.update("UPDATE wallets SET balance=balance-? WHERE customer_id=?",total,user);
    for(var inv:locked)
      recordPayment(user,column(inv,"invoice_id"),Long.parseLong(column(inv,"total_vnd")));
    db.update("INSERT INTO wallet_batches(batch_id,customer_id,amount,invoice_count) VALUES(?,?,?,?)",
      token,user,total,locked.size());
    return Map.of("status","PAID","amount",total,"count",locked.size());
  }

  @Transactional(noRollbackFor=PinFailure.class)
  public Map<String,Object> pay(String user,String id,String pin) {
    var inv=billing.row("SELECT * FROM invoices WHERE invoice_id=? FOR UPDATE",id);
    if(inv==null || !user.equals(column(inv,"customer_id"))) throw Api.absent();
    if(billing.row("SELECT entry_id FROM wallet_entries WHERE invoice_id=?",id)!=null)
      return Map.of("status","PAID");
    if(!"UNPAID".equals(column(inv,"status")) || BillingService.flag(inv,"needs_review")
        || billing.row("SELECT attempt_id FROM payment_attempts WHERE open_invoice_id=?",id)!=null)
      throw new Api.Error(409,"NOT_PAYABLE","Phiếu đã thanh toán hoặc đang được xử lý.");
    long amount=Long.parseLong(column(inv,"total_vnd"));
    long available=balance(user,true)-held(user);
    active(user,pin,true);
    if(amount<=0 || available<amount)
      throw new Api.Error(409,"LOW_BALANCE","Số dư không đủ. Vui lòng nạp thêm vào ví.");
    db.update("UPDATE wallets SET balance=balance-? WHERE customer_id=?",amount,user);
    recordPayment(user,id,amount);
    return Map.of("status","PAID");
  }

  private void recordPayment(String user,String id,long amount) {
    String attempt=UUID.randomUUID().toString(), ref="wallet-"+attempt;
    String now=Instant.now().toString();
    db.update("INSERT INTO wallet_entries(entry_id,customer_id,amount,status,created_at,invoice_id) VALUES(?,?,?,'SUCCEEDED',?,?)",
      attempt,user,-amount,System.currentTimeMillis(),id);
    db.update("INSERT INTO payment_attempts(attempt_id,invoice_id,status,payment_ref,created_at,verified_at) VALUES(?,?,'SUCCEEDED',?,?,?)",attempt,id,ref,now,now);
    db.update("INSERT INTO payment_ref_guards(payment_ref,invoice_id) VALUES(?,?)",ref,id);
    db.update("INSERT INTO collections(invoice_id,attempt_id,payment_ref,amount_vnd,collected_at,recorded_success_at,recording_basis) VALUES(?,?,?,?,?,?,'CURRENT_VERIFIED')",
      id,attempt,ref,Long.toString(amount),now,LocalDateTime.now(ZoneOffset.UTC));
    db.update("UPDATE invoices SET status='PAID',version=version+1 WHERE invoice_id=?",id);
    notifyWallet(db,attempt,user);
  }
}
