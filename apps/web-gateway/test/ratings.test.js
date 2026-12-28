import test from "node:test";
import assert from "node:assert/strict";
import {summarize} from "../public/p2/ratings.js";

test("ratings use Vietnam calendar days, station scope and six levels",()=>{
  const now=Date.parse("2026-12-28T00:10:00+07:00");
  const first=Date.parse("2026-12-22T00:00:00+07:00");
  const items=[{stationId:"a",score:1,submittedAt:first},
    {stationId:"a",score:6,submittedAt:now},
    {stationId:"b",score:5,submittedAt:now},
    {stationId:"a",score:3,submittedAt:first-1}];
  const report=summarize(items,7,"a",now);
  assert.equal(report.mean,3.5);
  assert.deepEqual(report.counts,[1,0,0,0,0,1]);
  assert.deepEqual(report.periods.map(p=>p.count),[1,0,0,0,0,0,1]);
  assert.equal(summarize(items,30,"",now).rows.length,4);
  assert.equal(summarize(items,90,"c",now).mean,null);
});
