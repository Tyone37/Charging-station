import test from "node:test";
import assert from "node:assert/strict";
import {Operations} from "../src/operations.js";
import {createPool, migrate, rows, one} from "../src/db.js";
import {iso,sqlTime} from "../src/domain.js";

// Run only on a disposable, freshly seeded database.
test("extension rechecks a competing booking, protects the next slot and is idempotent",
  {skip:process.env.EXTENSION_TEST_DB!=="1"}, async t=>{
  const pool=createPool();
  t.after(()=>pool.end());
  await migrate(pool);
  const start=Date.parse("2027-01-04T04:00:00Z"), minute=60000;
  let now=start-minute;
  const ops=new Operations(pool,{now:()=>now});
  const a={role:"CUSTOMER",id:"ext-a"}, b={role:"CUSTOMER",id:"ext-b"};
  const portId="port-a-1";
  await rows(pool,"UPDATE port SET last_signal_at=? WHERE port_id=?",[sqlTime(start),portId]);
  const {body:{bookingId}}=await ops.createBooking(a,"reserve",{portId,startAt:iso(start),endAt:iso(start+30*minute)});
  now=start;
  const tariff=await ops.currentTariff(pool,"station-1");
  const {body:{sessionId}}=await ops.start(a,bookingId,"start",{acceptedTariffVersion:tariff.tariffVersion});
  await rows(pool,"UPDATE charging_session SET status='CHARGING',started_at=? WHERE session_id=?",[sqlTime(now),sessionId]);
  await rows(pool,"UPDATE booking SET status='IN_USE',session_id=? WHERE booking_id=?",[sessionId,bookingId]);
  const quote=await ops.extendBooking(a,bookingId);
  assert.equal(quote.maxMinutes,90);
  await assert.rejects(ops.extendBooking(b,bookingId),{code:"NOT_FOUND"});
  await ops.createBooking(b,"next",{portId,startAt:iso(start+60*minute),endAt:iso(start+90*minute)});
  const extend=(minutes,key)=>ops.extendBooking(a,bookingId,key,{minutes,expectedEndAt:quote.endAt});
  await assert.rejects(extend(60,"old"),{code:"EXTENSION_CHANGED"});
  assert.equal((await ops.extendBooking(a,bookingId)).maxMinutes,30);
  await rows(pool,"UPDATE booking SET booking_mode='NOW' WHERE booking_id=?",[bookingId]);
  assert.equal((await ops.extendBooking(a,bookingId)).maxMinutes,25);
  const results=await Promise.all([extend(25,"same"),extend(25,"same")]);
  assert.deepEqual(results[0],results[1]);
  assert.equal(results[0].body.endAt,iso(start+55*minute));
  assert.equal((await ops.extendBooking(a,bookingId)).maxMinutes,0);
  assert.equal(iso((await one(pool,"SELECT end_at FROM charging_session WHERE session_id=?",[sessionId])).end_at),results[0].body.endAt);
  assert.equal((await one(pool,"SELECT customer_id FROM booking_slot WHERE port_id=? AND slot_start=?",[portId,sqlTime(start+60*minute)])).customer_id,b.id);
});
