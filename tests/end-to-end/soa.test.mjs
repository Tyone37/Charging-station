import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

const project = process.env.COMPOSE_PROJECT_NAME;
function docker(args, input) {
  return execFileSync("docker", args, {
    input,
    encoding: "utf8",
    timeout: 90000,
  }).trim();
}
const compose = (...args) => docker(["compose", "-p", project, ...args]);
const probe = (code) =>
  JSON.parse(
    docker(
      [
        "compose",
        "-p",
        project,
        "exec",
        "-T",
        "gateway",
        "node",
        "--input-type=module",
      ],
      code,
    ),
  );
const lookup = () =>
  probe(`
  const response = await fetch(process.env.REGISTRY_URL + "/internal/v1/registry/services/identity/instances",
    {headers:{"X-Internal-Key":process.env.INTERNAL_KEY}});
  console.log(JSON.stringify((await response.json()).instances));
`);
async function replicas(count) {
  for (let i = 0; i < 40; i++) {
    const addresses = lookup();
    if (addresses.length === count) return addresses;
    await sleep(1000);
  }
  assert.fail("Expected " + count + " registered Identity replicas");
}

test(
  "Gateway switches live Identity instances before lease expiry, then observes expiry and recovery",
  { skip: process.env.RUN_SOA !== "1" },
  async (t) => {
    assert.match(
      project || "",
      /^tram(fix|test)[a-z0-9_-]+$/,
      "Requires a disposable test project",
    );
    const base = process.env.P1_URL;
    assert.match(base || "", /^http:\/\/(localhost|127\.0\.0\.1):\d+$/);
    assert.equal(compose("ps", "-q", "identity").split("\n").length, 1);
    const scale = (n) =>
      compose(
        "up",
        "-d",
        "--no-deps",
        "--scale",
        "identity=" + n,
        "--wait",
        "identity",
      );
    const login = await fetch(base + "/api/v1/auth/login", {
      method: "POST",
      headers: { origin: base, "content-type": "application/json" },
      body: JSON.stringify({ identifier: "customer1", password: "Demo123!" }),
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get("set-cookie").split(";")[0];
    try {
      scale(2);
      const [a, b] = await replicas(2);
      assert.notEqual(a.baseUrl, b.baseUrl);
      const ids = compose("ps", "-q", "identity").split(/\r?\n/);
      const first = ids.find(
        (id) =>
          docker([
            "inspect",
            "--format",
            "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}",
            id,
          ]) === new URL(a.baseUrl).hostname,
      );
      assert.ok(first);
      docker(["pause", first]);
      const start = Date.now();
      try {
        const trace = probe(`
        import {createUpstream} from "./src/upstream.js";
        const calls=[];
        const upstream=createUpstream({
          registryUrl:process.env.REGISTRY_URL,internalKey:process.env.INTERNAL_KEY,
          fetchImpl:(url,options)=>{
            if(url.endsWith("/health")) calls.push(new URL(url).origin);
            return fetch(url,options);
          }
        });
        const response=await upstream("identity","/health");
        console.log(JSON.stringify({calls,status:response.status}));
      `);
        assert.deepEqual(trace, { calls: [a.baseUrl, b.baseUrl], status: 200 });
        t.diagnostic(
          a.instanceId +
            " -> " +
            b.instanceId +
            " in " +
            (Date.now() - start) +
            "ms",
        );
        await sleep(5100);
        const me = () =>
          fetch(base + "/api/v1/auth/me", {
            headers: { cookie },
            signal: AbortSignal.timeout(12000),
          });
        assert.equal((await me()).status, 200);
        assert.equal((await replicas(1))[0].instanceId, b.instanceId);
        t.diagnostic("Lease removed after " + (Date.now() - start) + "ms");
        assert.equal((await me()).status, 200);
      } finally {
        docker(["unpause", first]);
      }
      assert.ok((await replicas(2)).some((x) => x.instanceId === a.instanceId));
      // Docker's health probe may still reflect the pause after Registry has recovered.
      const health = () =>
        docker(["inspect", "--format", "{{.State.Health.Status}}", first]);
      for (let i = 0; i < 20 && health() !== "healthy"; i++) await sleep(1000);
      assert.equal(health(), "healthy");
    } finally {
      scale(1);
    }
  },
);

test(
  "Compose restarts an exited Identity process and preserves the session",
  { skip: process.env.RUN_SOA !== "1" },
  async (t) => {
    assert.match(project || "", /^tram(fix|test)[a-z0-9_-]+$/);
    const base = process.env.P1_URL;
    assert.match(base || "", /^http:\/\/(localhost|127\.0\.0\.1):\d+$/);
    const id = compose("ps", "-q", "identity");
    assert.match(id, /^[a-f0-9]{12,64}$/);
    await replicas(1);
    // Let the previous two-address cache expire. Login must never be replayed.
    await sleep(5100);
    const login = await fetch(base + "/api/v1/auth/login", {
      method: "POST",
      headers: { origin: base, "content-type": "application/json" },
      body: JSON.stringify({ identifier: "customer2", password: "Demo123!" }),
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get("set-cookie").split(";")[0];
    const restarts = () =>
      Number(docker(["inspect", "--format", "{{.RestartCount}}", id]));
    const before = restarts(),
      start = Date.now();
    // Exit only the disposable container's main process. Compose must recover it without a start command.
    compose(
      "exec",
      "-T",
      "identity",
      "node",
      "-e",
      "process.kill(1,'SIGTERM')",
    );
    for (let i = 0; i < 35; i++) {
      await sleep(1000);
      if (restarts() <= before) continue;
      const response = await fetch(base + "/api/v1/auth/me", {
        headers: { cookie },
        signal: AbortSignal.timeout(10000),
      });
      if (response.ok) {
        t.diagnostic(
          "Automatic restart and session recovery in " +
            (Date.now() - start) +
            "ms",
        );
        return;
      }
    }
    assert.fail("Identity failed to recover");
  },
);
