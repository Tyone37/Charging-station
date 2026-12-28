
import test from "node:test";
import assert from "node:assert/strict";
import {client, sql, until, control} from "./fixture.mjs";
const post=(c,path,body={},key)=>c(path,{method:"POST",body,key});
test("walk-in competes atomically, respects advance booking and stops at deadline", {
  skip:process.env.RUN_E2E!=="1",timeout:120000
}, async()=>{
  const a=await client("customer1"), b=await client("customer2"), manager=await client("manager");
  const initialNowCount=(await sql("SELECT * FROM booking WHERE booking_mode='NOW'")).length;
  const portId="port-a-1", quotePath="/ports/"+portId+"/walk-in-quote";
  assert.equal((await manager(quotePath)).status,403);
  const future=Math.ceil(Date.now()/1800000)*1800000+1800000;
  const reservation=await post(b,"/bookings",{portId,startAt:new Date(future).toISOString(),endAt:new Date(future+1800000).toISOString()});
  assert.equal(reservation.status,201,JSON.stringify(reservation));
  const quote=await a(quotePath);assert.equal(quote.status,200,JSON.stringify(quote));
  assert.equal(Date.parse(quote.body.endAt),future-300000);
  control("stop","chargers-a");
  const body={portId,mode:"NOW",acceptedTariffVersion:quote.body.tariffVersion,acceptedEndAt:quote.body.endAt};
  const stale=await post(a,"/bookings",{...body,acceptedTariffVersion:"obsolete-price"});
  assert.equal(stale.status,409);assert.equal(stale.body.code,"PRICE_CHANGED");
  assert.equal((await sql("SELECT * FROM booking WHERE booking_mode='NOW'")).length,initialNowCount,"failed start must roll back reservation");
  const results=await Promise.all([post(a,"/bookings",body,"walk-a"),post(b,"/bookings",body,"walk-b")]);
  assert.deepEqual(results.map(r=>r.status).sort(),[202,409]);
  const ix=results.findIndex(r=>r.status===202),winner=[a,b][ix],key=["walk-a","walk-b"][ix],started=results[ix];
  assert.equal((await post(winner,"/bookings",body,key)).body.sessionId,started.body.sessionId);
  const sid=started.body.sessionId;
  const record=(await sql("SELECT * FROM booking WHERE booking_id=?",[started.body.bookingId]))[0];
  assert.equal(record.booking_mode,"NOW");assert.ok(Date.now()-new Date(record.start_at).getTime()<10000);
  assert.equal(new Date(record.end_at).getTime(),future-300000);
  const before=(await b("/bookings/"+reservation.body.bookingId)).body;
  assert.equal(before.status,"CONFIRMED");assert.equal(Date.parse(before.startAt),future);
  const cmd=(await sql("SELECT payload FROM device_command WHERE session_id=? AND kind='START'",[sid]))[0].payload;
  const payload=typeof cmd==="string"?JSON.parse(cmd):cmd;
  assert.equal(Date.parse(payload.stopAt),future-300000);

  // Shorten the entire test contract consistently before the stopped source receives START.
  control("stop","operations");
  const deadline=new Date(Date.now()+20000).toISOString();
  await sql("UPDATE charging_session SET end_at=? WHERE session_id=?",[new Date(deadline),sid]);
  await sql("UPDATE booking SET end_at=? WHERE booking_id=?",[new Date(deadline),started.body.bookingId]);
  await sql("UPDATE device_command SET payload=JSON_SET(payload,'$.stopAt',?,'$.startBefore',?) WHERE session_id=? AND kind='START'",[deadline,deadline,sid]);
  await sql("UPDATE outbox SET payload=JSON_SET(payload,'$.command.stopAt',?,'$.command.startBefore',?) WHERE kind='COMMAND' AND aggregate_id IN (SELECT command_id FROM device_command WHERE session_id=? AND kind='START')",[deadline,deadline,sid]);
  await sql("UPDATE outbox SET status='RETRY',lease_token=NULL,lease_until=NULL,next_attempt_at=UTC_TIMESTAMP(6) WHERE kind='COMMAND' AND aggregate_id IN (SELECT command_id FROM device_command WHERE session_id=?)",[sid]);
  control("start","operations");
  control("start","chargers-a");
  await until(()=>winner("/sessions/"+sid),r=>r.body.status==="CHARGING","walk-in starts without waiting for half hour");
  const blocked=await post(ix===0?b:a,"/bookings",{
    portId,startAt:new Date(Math.ceil(Date.now()/1800000)*1800000).toISOString(),
    endAt:new Date(Math.ceil(Date.now()/1800000)*1800000+1800000).toISOString()
  });
  assert.equal(blocked.status,409);
  await until(()=>winner("/sessions/"+sid),r=>r.body.status==="COMPLETED","automatic deadline stop and finalized meter");
  assert.equal((await b("/bookings/"+reservation.body.bookingId)).body.status,"CONFIRMED");

  await until(()=>winner("/sessions/"+sid),r=>!!r.body.handoverAt,"device handover releases walk-in slots");
  await sql("UPDATE booking_slot SET slot_start=FROM_UNIXTIME(FLOOR(UNIX_TIMESTAMP(UTC_TIMESTAMP())/1800)*1800) WHERE booking_id=?", [reservation.body.bookingId]);
  assert.equal((await a(quotePath)).status,409,"an advance reservation covering current half-hour must block walk-in");
  await post(b,"/bookings/"+reservation.body.bookingId+"/cancel");
});
