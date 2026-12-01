import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import mysql from "mysql2/promise";
import { createStore } from "../src/store.js";
import {
  hashPassword,
  hashToken,
  newSecret,
  verifyPassword,
} from "../src/security.js";

test(
  "MySQL sessions survive service restart, revoke durably and throttle known/unknown identifiers",
  { skip: process.env.RUN_DB_TESTS !== "true" },
  async () => {
    const env = process.env;
    const connection = await mysql.createConnection({
      host: env.DB_HOST,
      port: Number(env.DB_PORT),
      user: env.DB_USER,
      password: env.DB_PASSWORD,
      database: env.DB_NAME,
      allowPublicKeyRetrieval: env.DB_ALLOW_PUBLIC_KEY_RETRIEVAL === "true",
    });
    const id = `identity-test-${randomUUID()}`,
      unknown = `${id}-unknown`,
      tokenHash = hashToken(newSecret()),
      expiredHash = hashToken(newSecret());
    let store;
    try {
      store = await createStore(env);
      await connection.execute(
        "INSERT INTO accounts(account_id,identifier,password_hash,role) VALUES(?,?,?,?)",
        [id, id, await hashPassword("test-password"), "CUSTOMER"],
      );
      assert.equal(
        (await store.authenticate(id, "test-password", verifyPassword))
          .accountId,
        id,
      );
      await store.createSession({
        tokenHash,
        accountId: id,
        csrfToken: newSecret(),
        expiresAt: new Date(Date.now() + 60000),
      });
      await store.createSession({
        tokenHash: expiredHash,
        accountId: id,
        csrfToken: newSecret(),
        expiresAt: new Date(Date.now() - 1000),
      });
      await store.close();
      store = await createStore(env);
      assert.equal((await store.findSession(tokenHash)).accountId, id);
      assert.equal(await store.findSession(expiredHash), null);
      await store.revokeSession(tokenHash);
      await store.close();
      store = await createStore(env);
      assert.equal(await store.findSession(tokenHash), null);
      for (const identifier of [id, unknown]) {
        for (let i = 0; i < 4; i++)
          assert.equal(
            (await store.authenticate(identifier, "wrong", verifyPassword))
              .throttled,
            false,
          );
        assert.equal(
          (await store.authenticate(identifier, "wrong", verifyPassword))
            .throttled,
          true,
        );
        assert.equal(
          (
            await store.authenticate(
              identifier,
              "test-password",
              verifyPassword,
            )
          ).throttled,
          true,
        );
      }
      await store.close();
      store = await createStore(env);
      assert.equal(
        (await store.authenticate(id, "test-password", verifyPassword))
          .throttled,
        true,
      );
    } finally {
      if (store) await store.close();
      await connection.execute("DELETE FROM auth_sessions WHERE account_id=?", [
        id,
      ]);
      await connection.execute(
        "DELETE FROM login_guards WHERE identifier_hash IN (?,?)",
        [hashToken(id), hashToken(unknown)],
      );
      await connection.execute("DELETE FROM accounts WHERE account_id=?", [id]);
      await connection.end();
    }
  },
);
