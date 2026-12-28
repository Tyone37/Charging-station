import { randomUUID } from "node:crypto";
import { rows, one, transaction } from "./db.js";
import {
  fail,
  identifier,
  integer,
  sqlTime,
  iso,
  signalDisconnected,
} from "./domain.js";
import { fields, text, cas, windows } from "./management.js";
const code = (value) => {
  value = text(value, 120).toLowerCase();
  if (!/^[a-z0-9_.:-]+$/.test(value)) fail(400, "VALIDATION_ERROR");
  return value;
};
function metadata(b) {
  text(b.name);
  text(b.address, 400);
  if (
    typeof b.latitude !== "number" ||
    !Number.isFinite(b.latitude) ||
    Math.abs(b.latitude) > 90 ||
    typeof b.longitude !== "number" ||
    !Number.isFinite(b.longitude) ||
    Math.abs(b.longitude) > 180
  )
    fail(400, "VALIDATION_ERROR");
}
function safeImageUrl(value) {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || value.length > 500)
    fail(400, "VALIDATION_ERROR", "Đường dẫn ảnh không hợp lệ.");
  if (
    !/^(?:\.\/assets\/stations\/[A-Za-z0-9_.-]+|\/uploads\/stations\/[A-Za-z0-9_.-]+)$/.test(
      value,
    )
  )
    fail(400, "VALIDATION_ERROR", "Đường dẫn ảnh không hợp lệ.");
  return value;
}
export const CatalogMethods = {
  async createStation(actor, key, body, correlation) {
    if (actor.role !== "MANAGER" || !actor.stationCreate)
      fail(403, "ACCESS_DENIED");
    fields(
      body,
      [
        "code",
        "name",
        "address",
        "latitude",
        "longitude",
        "openingWindows",
        "initialTariff",
        "reason",
      ],
      ["imageUrl"],
    );
    metadata(body);
    const imageUrl = safeImageUrl(body.imageUrl);
    text(body.reason);
    const ccode = code(body.code),
      ws = windows(body.openingWindows);
    fields(body.initialTariff, ["priceVndPerKwh"]);
    integer(body.initialTariff.priceVndPerKwh, {
      positive: true,
      max: 1000000000n,
    });
    return transaction(this.pool, async (c) => {
      await this.requestGuard(c, actor, "CREATE_STATION");
      return this.ops.receipt(
        c,
        actor,
        "CREATE_STATION",
        "",
        key,
        body,
        async () => {
          const id = randomUUID(),
            at = sqlTime(this.ops.now());
          try {
            await rows(
              c,
              "INSERT INTO station(station_id,code,name,address,latitude,longitude,image_url,service_status,config_version,created_at) VALUES(?,?,?,?,?,?,?,'OUT_OF_SERVICE',1,?)",
              [
                id,
                ccode,
                text(body.name),
                text(body.address, 400),
                body.latitude,
                body.longitude,
                imageUrl,
                at,
              ],
            );
          } catch (e) {
            if (e.code === "ER_DUP_ENTRY") fail(409, "CODE_EXISTS");
            throw e;
          }
          for (const w of ws)
            await rows(
              c,
              "INSERT INTO opening_window(station_id,day_of_week,start_minute,end_minute) VALUES(?,?,?,?)",
              [id, w.dayOfWeek, w.startMinute, w.endMinute],
            );
          await rows(
            c,
            "INSERT INTO tariff(tariff_version,station_id,price_vnd_per_kwh,effective_at,changed_by) VALUES(?,?,?,?,?)",
            [randomUUID(), id, body.initialTariff.priceVndPerKwh, at, actor.id],
          );
          await rows(
            c,
            "INSERT INTO station_grant(account_id,station_id,enabled,can_resolve_session,can_verify_payment,version,changed_at,changed_by) VALUES(?,?,TRUE,FALSE,FALSE,1,?,?)",
            [actor.id, id, at, actor.id],
          );
          await this.ops.audit(
            c,
            actor.id,
            "STATION_CREATED",
            id,
            { stationId: id, resourceType: "STATION" },
            correlation,
          );
          return {
            status: 201,
            body: {
              stationId: id,
              configVersion: 1,
              serviceStatus: "OUT_OF_SERVICE",
              creatorGrant: {
                enabled: true,
                canResolveSession: false,
                canVerifyPayment: false,
                version: 1,
              },
            },
          };
        },
      );
    });
  },
  async createChild(actor, type, parentId, key, body, correlation, opts = {}) {
    const port = type === "PORT";
    fields(
      body,
      port
        ? [
            "code",
            "label",
            "connectorType",
            "ratedPowerW",
            "sourceId",
            "deviceId",
            "reason",
          ]
        : ["code", "label", "reason"],
    );
    const ccode = code(body.code),
      label = text(body.label);
    text(body.reason);
    if (port) this.portSpec(body);
    return transaction(this.pool, async (c) => {
      const parent = await this.lockTarget(
        c,
        actor,
        port ? "PILLAR" : "STATION",
        parentId,
        null,
        opts,
      );
      return this.ops.receipt(
        c,
        actor,
        `CREATE_${type}`,
        parentId,
        key,
        body,
        async () => {
          const id = randomUUID();
          try {
            if (port) {
              await rows(
                c,
                "INSERT INTO port(port_id,station_id,pillar_id,code,label,connector_type,rated_power_w,source_id,device_id,service_status,version,created_at) VALUES(?,?,?,?,?,?,?,?,?,'OUT_OF_SERVICE',1,?)",
                [
                  id,
                  parent.stationId,
                  parent.id,
                  ccode,
                  label,
                  body.connectorType,
                  body.ratedPowerW,
                  body.sourceId,
                  body.deviceId,
                  sqlTime(this.ops.now()),
                ],
              );
              await rows(
                c,
                "UPDATE binding_revision SET revision=revision+1 WHERE singleton=1",
              );
            } else
              await rows(
                c,
                "INSERT INTO pillar(pillar_id,station_id,code,label,service_status,version,created_at) VALUES(?,?,?,?,'OUT_OF_SERVICE',1,?)",
                [id, parent.stationId, ccode, label, sqlTime(this.ops.now())],
              );
          } catch (e) {
            if (e.code === "ER_DUP_ENTRY") fail(409, "CODE_EXISTS");
            throw e;
          }
          await this.ops.audit(
            c,
            actor.id,
            `${type}_CREATED`,
            id,
            { stationId: parent.stationId, resourceType: type },
            correlation,
          );
          return {
            status: 201,
            body: {
              [port ? "portId" : "pillarId"]: id,
              stationId: parent.stationId,
              ...(port ? { pillarId: parent.id } : {}),
              code: ccode,
              label,
              serviceStatus: "OUT_OF_SERVICE",
              version: 1,
            },
          };
        },
      );
    });
  },
  portSpec(body) {
    text(body.connectorType, 32);
    integer(body.ratedPowerW, { positive: true, max: 1000000n });
    if (!["charger-a", "charger-b"].includes(body.sourceId))
      fail(400, "VALIDATION_ERROR");
    identifier(body.deviceId);
  },
  async updateCatalog(actor, type, id, key, body, correlation, opts = {}) {
    fields(
      body,
      type === "STATION"
        ? [
            "expectedVersion",
            "name",
            "address",
            "latitude",
            "longitude",
            "reason",
          ]
        : ["expectedVersion", "label", "reason"],
      type === "STATION" ? ["imageUrl"] : [],
    );
    text(body.reason);
    const hasImageUrl =
      type === "STATION" && Object.prototype.hasOwnProperty.call(body, "imageUrl");
    const imageUrl = hasImageUrl ? safeImageUrl(body.imageUrl) : undefined;
    if (type === "STATION") metadata(body);
    else text(body.label);
    return transaction(this.pool, async (c) => {
      const t = await this.lockTarget(c, actor, type, id, null, opts);
      return this.ops.receipt(
        c,
        actor,
        `UPDATE_${type}`,
        id,
        key,
        body,
        async () => {
          cas(body.expectedVersion, t.version);
          if (type === "STATION")
            await rows(
              c,
              hasImageUrl
                ? "UPDATE station SET name=?,address=?,latitude=?,longitude=?,image_url=? WHERE station_id=?"
                : "UPDATE station SET name=?,address=?,latitude=?,longitude=? WHERE station_id=?",
              hasImageUrl
                ? [
                    text(body.name),
                    text(body.address, 400),
                    body.latitude,
                    body.longitude,
                    imageUrl,
                    id,
                  ]
                : [
                    text(body.name),
                    text(body.address, 400),
                    body.latitude,
                    body.longitude,
                    id,
                  ],
            );
          else
            await rows(c, `UPDATE ${t.table} SET label=? WHERE ${t.pk}=?`, [
              text(body.label),
              id,
            ]);
          const v = await this.bump(c, t);
          await this.ops.audit(
            c,
            actor.id,
            `${type}_UPDATED`,
            id,
            { stationId: t.stationId, resourceType: type },
            correlation,
          );
          return {
            status: 200,
            body: {
              [type === "STATION"
                ? "stationId"
                : type === "PILLAR"
                  ? "pillarId"
                  : "portId"]: id,
              [type === "STATION" ? "configVersion" : "version"]: v,
              serviceStatus: t.row.service_status,
            },
          };
        },
      );
    });
  },
  async assertReady(c, t, excludeJob = null) {
    const ports = await this.ports(c, t);
    if (!ports.length) fail(409, "CONFIG_NOT_READY");
    let usable = 0;
    let deferredByChildJob = 0;
    for (const p of ports) {
      const otherJobs = await this.jobsForPort(c, p, excludeJob);
      const ancestorJob = otherJobs.some((j) => {
        if (excludeJob && j.target_type === t.type && j.target_id === t.id)
          return false;
        return (
          t.type === "PORT" ||
          j.target_type === "STATION" ||
          (t.type === "PILLAR" &&
            j.target_type === "PILLAR" &&
            j.target_id === t.id)
        );
      });
      if (ancestorJob) fail(409, "MAINTENANCE_ACTIVE");
      const hold = await one(c, "SELECT 1 FROM port_hold WHERE port_id=?", [
        p.port_id,
      ]);
      const issue = await one(
        c,
        "SELECT 1 FROM incident i JOIN incident_issue x ON x.incident_id=i.incident_id WHERE i.port_id=? AND x.status='OPEN' LIMIT 1",
        [p.port_id],
      );
      if (hold || issue) {
        if (t.type === "PORT") fail(409, "EVIDENCE_REQUIRED");
        deferredByChildJob++;
        continue;
      }
      const pillar =
        t.type === "STATION"
          ? await one(
              c,
              "SELECT service_status FROM pillar WHERE pillar_id=?",
              [p.pillar_id],
            )
          : null;
      // Restoring an ancestor does not activate unused child ports or pillars.
      // Their holds/issues were checked above, but they need no heartbeat yet.
      const willServe =
        t.type === "PORT" ||
        (p.service_status === "AVAILABLE" &&
          (t.type !== "STATION" || pillar?.service_status === "AVAILABLE"));
      if (!willServe || otherJobs.length) {
        if (excludeJob && otherJobs.length) deferredByChildJob++;
        continue;
      }
      if (signalDisconnected(p.last_signal_at, this.ops.now())) {
        if (t.type === "PORT") fail(409, "PORT_OFFLINE");
        continue;
      }
      usable++;
    }
    if (!usable && !deferredByChildJob && !excludeJob)
      fail(409, "PORT_OFFLINE");
    if (t.type === "PORT") {
      const parent = await one(
        c,
        "SELECT service_status FROM pillar WHERE pillar_id=?",
        [t.row.pillar_id],
      );
      const station = await one(
        c,
        "SELECT service_status FROM station WHERE station_id=?",
        [t.stationId],
      );
      if (
        parent?.service_status === "MAINTENANCE" ||
        station?.service_status === "MAINTENANCE"
      )
        fail(409, "MAINTENANCE_ACTIVE");
    }
    if (t.type === "STATION") {
      await this.ops.currentTariff(c, t.id);
      const ws = await rows(
        c,
        "SELECT * FROM opening_window WHERE station_id=?",
        [t.id],
      );
      windows(
        ws.map((w) => ({
          dayOfWeek: w.day_of_week,
          startMinute: w.start_minute,
          endMinute: w.end_minute,
        })),
      );
    }
  },
  async activate(actor, type, id, key, body, correlation, opts = {}) {
    fields(body, ["expectedVersion", "reason"]);
    text(body.reason);
    return transaction(this.pool, async (c) => {
      const t = await this.lockTarget(c, actor, type, id, null, opts);
      return this.ops.receipt(
        c,
        actor,
        `ACTIVATE_${type}`,
        id,
        key,
        body,
        async () => {
          cas(body.expectedVersion, t.version);
          await this.assertReady(c, t);
          const v = await this.bump(c, t, "AVAILABLE");
          await this.ops.audit(
            c,
            actor.id,
            `${type}_ACTIVATED`,
            id,
            { stationId: t.stationId, resourceType: type },
            correlation,
          );
          return {
            status: 200,
            body: {
              [type === "STATION"
                ? "stationId"
                : type === "PILLAR"
                  ? "pillarId"
                  : "portId"]: id,
              [type === "STATION" ? "configVersion" : "version"]: v,
              serviceStatus: "AVAILABLE",
            },
          };
        },
      );
    });
  },
};
