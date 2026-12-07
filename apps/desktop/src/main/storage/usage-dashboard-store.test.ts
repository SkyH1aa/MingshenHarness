import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { cpus, tmpdir, totalmem } from "node:os";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { type RequestUsage, usageRecorder } from "../token-saver/usage";
import { DATABASE_MIGRATIONS, openDatabase, PRE_V12_BACKUP_MARKER } from "./database";
import { Repository } from "./repository";
import { DATABASE_SCHEMA_VERSION } from "./schema-version";
import { UsageDashboardStore } from "./usage-dashboard-store";

const databases: DatabaseSync[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});
const range = { from: "2026-12-01", to: "2026-12-03", timeZone: "UTC" };

function session(db: DatabaseSync, id = "fixture"): void {
  db.prepare(`insert into sessions(id,title,workspace_path,permission_mode,created_at,updated_at,last_opened_at)
    values(?,? ,null,'request_approval',?,?,?)`).run(
    id,
    "Synthetic usage fixture",
    "2026-01-01T00:00:00.000Z",
    "2026-01-01T00:00:00.000Z",
    "2026-01-01T00:00:00.000Z",
  );
}

function request(overrides: Partial<RequestUsage> = {}): RequestUsage {
  return {
    requestId: randomUUID(),
    wireStarted: true,
    startedAt: "2026-12-01T12:00:00.000Z",
    inputTokens: 100,
    outputTokens: 20,
    totalTokens: 120,
    cachedInputTokens: 60,
    cacheCreationInputTokens: null,
    completed: true,
    ...overrides,
  };
}

function fixture() {
  const db = openDatabase(":memory:");
  databases.push(db);
  session(db);
  db.prepare("update usage_dashboard_meta set started_at=?").run("2026-01-01T00:00:00.000Z");
  const repository = new Repository(db);
  const record = usageRecorder(repository, "fixture", "agent");
  return { db, repository, record, store: repository.usageDashboard };
}

describe("persisted usage dashboard", () => {
  it("deduplicates receipts and never adds cache reads to token totals", () => {
    const f = fixture();
    const measured = request();
    f.record(measured);
    f.record({ ...measured, totalTokens: 999 });
    const view = f.store.snapshot(range);
    expect(view.totals).toMatchObject({
      requestCount: 1,
      inputTokens: 100,
      outputTokens: 20,
      cachedInputTokens: 60,
      totalTokens: 120,
      reportedCount: 1,
      unknownCount: 0,
    });
    expect(view.allTimeTotals).toEqual(view.totals);
    expect(f.repository.getSetting("tokenSaver.usage.fixture")).toMatchObject({
      agent: { requests: 1, totalTokens: 120 },
    });
    expect(view.peakDay?.date).toBe("2026-12-01");
    expect(view.latestAt).toBe(measured.startedAt);
  });

  it("distinguishes unreported dimensions, partial responses, measured zero and absent requests", () => {
    const f = fixture();
    f.record(
      request({
        inputTokens: null,
        outputTokens: null,
        totalTokens: null,
        cachedInputTokens: null,
      }),
    );
    let day = f.store.snapshot(range).daily[0];
    expect(day).toMatchObject({
      inputTokens: null,
      outputTokens: null,
      totalTokens: null,
      unknownCount: 1,
      coverage: "partial",
    });
    f.record(
      request({ inputTokens: null, outputTokens: 7, totalTokens: null, cachedInputTokens: null }),
    );
    day = f.store.snapshot(range).daily[0];
    expect(day).toMatchObject({
      inputTokens: null,
      outputTokens: 7,
      totalTokens: 7,
      partialCount: 1,
      unknownCount: 1,
    });
    f.record(
      request({
        startedAt: "2026-12-02T00:00:00.000Z",
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        cachedInputTokens: 0,
        cacheCreationInputTokens: 0,
      }),
    );
    const days = f.store.snapshot(range).daily;
    expect(days[1]).toMatchObject({
      requestCount: 1,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      cachedInputTokens: 0,
      coverage: "complete",
    });
    expect(days[2]).toMatchObject({ requestCount: 0, totalTokens: 0, coverage: "complete" });
  });

  it("keeps failed actual retries distinct while excluding before-wire failures", () => {
    const f = fixture();
    f.record(request({ wireStarted: false, completed: false }));
    expect(f.repository.getSetting("tokenSaver.usage.fixture")).toBeNull();
    f.record(request({ completed: false }));
    f.record(request());
    expect(f.store.snapshot(range).totals).toMatchObject({
      requestCount: 2,
      totalTokens: 240,
      failedCount: 1,
    });
  });

  it("rolls ledger and rollup back when legacy accounting fails", () => {
    const f = fixture();
    expect(() =>
      f.store.record("fixture", "agent", request(), () => {
        throw new Error("synthetic commit failure");
      }),
    ).toThrow("synthetic commit failure");
    expect(f.db.prepare("select count(*) n from usage_requests").get()?.n).toBe(0);
    expect(f.store.snapshot(range).allTimeTotals.requestCount).toBe(0);
  });

  it("rejects invalid cache subsets and invalid numeric measurements without fabricating zero", () => {
    const f = fixture();
    f.record(
      request({
        inputTokens: -1,
        outputTokens: Number.NaN,
        totalTokens: Number.POSITIVE_INFINITY,
        cachedInputTokens: 100,
      }),
    );
    expect(f.store.snapshot(range).totals).toMatchObject({
      inputTokens: null,
      outputTokens: null,
      totalTokens: null,
      cachedInputTokens: null,
      unknownCount: 1,
    });
    f.record(request({ cachedInputTokens: 101 }));
    expect(f.store.snapshot(range).totals.cachedInputTokens).toBeNull();
  });

  it("removes persisted usage with the retained session and does not duplicate it into forks", () => {
    const f = fixture();
    f.record(request());
    const fork = f.repository.forkSession("fixture");
    expect(f.store.snapshot(range).allTimeTotals.requestCount).toBe(1);
    f.repository.removeSession("fixture");
    expect(f.repository.getSession(fork.id)).not.toBeNull();
    expect(f.store.snapshot(range).allTimeTotals).toMatchObject({
      requestCount: 0,
      totalTokens: 0,
    });
    expect(f.store.snapshot(range).allTimeLatestAt).toBeNull();
  });

  it("uses inclusive local days rather than UTC date slices", () => {
    const f = fixture();
    f.record(request({ startedAt: "2026-12-01T15:59:59.999Z" }));
    f.record(request({ startedAt: "2026-12-01T16:00:00.000Z" }));
    expect(
      f.store.snapshot({ from: "2026-12-01", to: "2026-12-01", timeZone: "Asia/Shanghai" }).totals
        .requestCount,
    ).toBe(1);
    expect(
      f.store.snapshot({ from: "2026-12-02", to: "2026-12-02", timeZone: "Asia/Shanghai" })
        .latestAt,
    ).toBe("2026-12-01T16:00:00.000Z");
  });

  it.each([
    ["2026-03-08", "2026-03-08T05:00:00.000Z", "2026-03-09T04:00:00.000Z"],
    ["2026-11-01", "2026-11-01T04:00:00.000Z", "2026-11-02T05:00:00.000Z"],
  ])("respects the variable length of DST calendar day %s", (date, start, end) => {
    const f = fixture();
    for (const startedAt of [
      new Date(Date.parse(start) - 1).toISOString(),
      start,
      new Date(Date.parse(end) - 1).toISOString(),
      end,
    ])
      f.record(request({ startedAt }));
    expect(
      f.store.snapshot({ from: date, to: date, timeZone: "America/New_York" }).totals.requestCount,
    ).toBe(2);
  });

  it("marks pre-ledger dates unavailable and the first partial day honestly", () => {
    const f = fixture();
    f.db.prepare("update usage_dashboard_meta set started_at=?").run("2026-12-02T12:00:00.000Z");
    const view = f.store.snapshot(range);
    expect(view.daily.map((day) => day.coverage)).toEqual(["unavailable", "partial", "complete"]);
    expect(view.daily[0]?.totalTokens).toBeNull();
    expect(f.store.snapshot({ ...range, to: range.from }).totals.totalTokens).toBeNull();
  });

  it("bounds aggregation to 366 days and uses an indexed timestamp range", () => {
    const f = fixture();
    expect(
      f.store.snapshot({ from: "2026-01-01", to: "2027-01-01", timeZone: "UTC" }).daily,
    ).toHaveLength(366);
    const plan = f.db
      .prepare(
        "explain query plan select sum(input_tokens) from usage_requests indexed by usage_requests_started_idx where started_at>=? and started_at<?",
      )
      .all("2026-01-01", "2027-01-01");
    expect(JSON.stringify(plan)).toContain(
      "usage_requests_started_idx (started_at>? AND started_at<?)",
    );
    expect(f.db.prepare("select count(*) n from usage_dashboard_totals").get()?.n).toBe(1);
  });

  it.each([
    null,
    [],
    { from: "2026-02-30" },
    { to: "not-a-date" },
    { timeZone: "not/a/timezone" },
    { timeZone: 1 },
    { from: "2026-12-03", to: "2026-12-01" },
    { from: "2025-01-01", to: "2026-01-02" },
  ])("rejects malformed or unbounded query %j", (input) => {
    expect(() => fixture().store.snapshot(input)).toThrow();
  });

  it("defaults to thirty natural days in the requested time zone", () => {
    const f = fixture();
    const store = new UsageDashboardStore(f.db, () => new Date("2026-12-03T23:30:00.000Z"));
    expect(store.snapshot({ timeZone: "Asia/Shanghai" }).range).toEqual({
      from: "2026-11-05",
      to: "2026-12-04",
      timeZone: "Asia/Shanghai",
      maxDays: 366,
    });
  });
});

describe("schema eleven usage compatibility and recovery", () => {
  it("backs up real old state, preserves undated totals once, and makes a byte-identical recovery copy", async () => {
    const root = await mkdtemp(join(tmpdir(), "mingshen-usage-v12-"));
    const path = join(root, "legacy.sqlite");
    let db = new DatabaseSync(path);
    const legacy = {
      agent: {
        requests: 3,
        inputTokens: 200,
        outputTokens: 40,
        totalTokens: 240,
        unmeasuredRequests: 1,
        partialRequests: 0,
        failedRequests: 1,
        cachedInputTokens: 80,
        cacheMeasuredRequests: 2,
      },
    };
    try {
      for (const migration of DATABASE_MIGRATIONS.slice(0, 11)) db.exec(migration);
      db.exec("pragma user_version=11");
      session(db);
      session(db, "malformed");
      const put = db.prepare("insert into app_settings values(?,?,?)");
      put.run("tokenSaver.usage.fixture", JSON.stringify(legacy), "2026-12-02T00:00:00.000Z");
      put.run("tokenSaver.usage.malformed", "{broken", "2026-12-02T00:00:00.000Z");
      put.run(
        "context.checkpoint.fixture",
        '{"summary":"Keep checkpoint"}',
        "2026-12-02T00:00:00.000Z",
      );
      db.prepare("insert into messages values(?,?,?,?,?,?)").run(
        "m",
        "fixture",
        1,
        "user",
        '[{"type":"text","text":"Keep history"}]',
        "2026-12-02T00:00:00.000Z",
      );
      db.close();
      for (let launch = 0; launch < 2; launch++) {
        db = openDatabase(path);
        const repository = new Repository(db);
        const snapshot = repository.usageDashboard.snapshot({ ...range, to: "2026-12-02" });
        expect(snapshot.allTimeTotals).toMatchObject({
          requestCount: 3,
          totalTokens: 240,
          cachedInputTokens: 80,
          unknownCount: 1,
          failedCount: 1,
        });
        expect(snapshot.totals.totalTokens).toBeNull();
        expect(snapshot.peakDay).toBeNull();
        expect(snapshot.latestAt).toBeNull();
        expect(snapshot.coverage).toMatchObject({
          legacyUndatedRequestCount: 3,
          legacyUndatedSessionCount: 2,
          legacyInvalidSessionCount: 1,
          legacyIncludedInAllTime: true,
        });
        expect(repository.getSetting("tokenSaver.usage.fixture")).toEqual(legacy);
        expect(repository.getMessages("fixture")[0]?.parts).toEqual([
          { type: "text", text: "Keep history" },
        ]);
        expect(repository.getSetting("context.checkpoint.fixture")).toEqual({
          summary: "Keep checkpoint",
        });
        db.close();
      }
      const backups = (await readdir(root)).filter((name) => name.includes(PRE_V12_BACKUP_MARKER));
      expect(backups).toHaveLength(1);
      const backupName = backups[0];
      if (!backupName) throw new Error("Missing migration backup");
      const recoveryPath = join(root, "recovered.sqlite");
      const receipt = JSON.parse(
        execFileSync(
          process.execPath,
          [
            resolve("../../scripts/restore-database-backup.cjs"),
            "--backup",
            join(root, backupName),
            "--output",
            recoveryPath,
          ],
          { encoding: "utf8" },
        ),
      );
      expect(receipt).toMatchObject({ schema: 11, activated: false, integrity: "ok" });
      db = new DatabaseSync(recoveryPath, { readOnly: true });
      expect(db.prepare("pragma user_version").get()?.user_version).toBe(11);
      expect(
        db.prepare("select value_json from app_settings where key='tokenSaver.usage.fixture'").get()
          ?.value_json,
      ).toBe(JSON.stringify(legacy));
      db.close();
      db = openDatabase(path);
      const repository = new Repository(db);
      usageRecorder(repository, "fixture", "agent")(request());
      expect(repository.usageDashboard.snapshot(range).allTimeTotals.totalTokens).toBe(360);
      repository.removeSession("fixture");
      expect(repository.usageDashboard.snapshot(range).coverage.legacyUndatedRequestCount).toBe(0);
      expect(repository.usageDashboard.snapshot(range).allTimeTotals.requestCount).toBe(0);
    } finally {
      db.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rolls back a failed schema twelve migration without changing the old data", async () => {
    const root = await mkdtemp(join(tmpdir(), "mingshen-usage-failed-"));
    const path = join(root, "legacy.sqlite");
    let db = new DatabaseSync(path);
    try {
      for (const migration of DATABASE_MIGRATIONS.slice(0, 11)) db.exec(migration);
      session(db);
      db.exec("pragma user_version=11; create table usage_requests(fixture text)");
      db.close();
      expect(() => openDatabase(path)).toThrow(/usage_requests.*already exists/);
      db = new DatabaseSync(path);
      expect(db.prepare("pragma user_version").get()?.user_version).toBe(11);
      expect(db.prepare("select id from sessions").get()?.id).toBe("fixture");
      expect(
        db.prepare("select name from sqlite_master where name='usage_dashboard_meta'").get(),
      ).toBeUndefined();
      expect(db.prepare("pragma integrity_check").get()?.integrity_check).toBe("ok");
      expect(
        (await readdir(root)).filter((name) => name.includes(PRE_V12_BACKUP_MARKER)),
      ).toHaveLength(1);
    } finally {
      db.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("off-main-thread usage reads", () => {
  it("uses disk-backed read-only workers, bounds concurrency, and recovers after query errors", async () => {
    const root = await mkdtemp(join(tmpdir(), "mingshen-usage-worker-"));
    const db = openDatabase(join(root, "fixture.sqlite"));
    try {
      session(db);
      const repository = new Repository(db);
      usageRecorder(repository, "fixture", "agent")(request());
      const first = repository.usageDashboard.snapshotAsync(range);
      const second = repository.usageDashboard.snapshotAsync(range);
      await expect(repository.usageDashboard.snapshotAsync(range)).rejects.toThrow("busy");
      expect((await first).allTimeTotals.totalTokens).toBe(120);
      expect((await second).allTimeTotals.requestCount).toBe(1);
      await expect(
        repository.usageDashboard.snapshotAsync({ ...range, from: "invalid" }),
      ).rejects.toThrow("YYYY-MM-DD");
      expect((await repository.usageDashboard.snapshotAsync(range)).allTimeTotals.totalTokens).toBe(
        120,
      );
      expect(db.prepare("pragma user_version").get()?.user_version).toBe(DATABASE_SCHEMA_VERSION);
      expect(db.prepare("select count(*) n from usage_requests").get()?.n).toBe(1);
    } finally {
      db.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("keeps the caller responsive during cold 365 and 366 day indexed aggregation", async () => {
    const root = await mkdtemp(join(tmpdir(), "mingshen-usage-benchmark-"));
    const db = openDatabase(join(root, "fixture.sqlite"));
    const sampleCount = 50_000;
    try {
      session(db);
      db.prepare("update usage_dashboard_meta set started_at=?").run("2026-01-01T00:00:00.000Z");
      const insert = db.prepare(`insert into usage_requests
        (request_id,session_id,kind,started_at,completed,input_tokens,output_tokens,total_tokens,cached_tokens)
        values(?,'fixture','agent',?,1,100,20,120,60)`);
      db.exec("begin");
      for (let index = 0; index < sampleCount; index++)
        insert.run(
          `request-${index}`,
          new Date(Date.parse("2026-01-01T00:00:00.000Z") + index * 600_000).toISOString(),
        );
      db.exec("commit");
      const store = new UsageDashboardStore(db);
      const samples: Array<{
        days: number;
        durationMs: number;
        heartbeatMaxLateMs: number;
        heartbeatSamples: number;
      }> = [];
      for (const [days, to] of [
        [365, "2026-12-31"],
        [366, "2027-01-01"],
      ] as const) {
        let previous = performance.now();
        let maxLate = 0;
        let ticks = 0;
        const heartbeat = setInterval(() => {
          const now = performance.now();
          maxLate = Math.max(maxLate, now - previous - 5);
          previous = now;
          ticks++;
        }, 5);
        const start = performance.now();
        try {
          const result = await store.snapshotAsync({
            from: "2026-01-01",
            to,
            timeZone: "America/New_York",
          });
          expect(result.daily).toHaveLength(days);
          expect(result.allTimeTotals).toMatchObject({
            requestCount: sampleCount,
            totalTokens: sampleCount * 120,
          });
          expect(ticks).toBeGreaterThan(0);
          samples.push({
            days,
            durationMs: performance.now() - start,
            heartbeatMaxLateMs: Math.max(0, maxLate),
            heartbeatSamples: ticks,
          });
        } finally {
          clearInterval(heartbeat);
        }
      }
      console.info(
        "usage-dashboard-cold-benchmark",
        JSON.stringify({
          sampleCount,
          cpu: cpus()[0]?.model,
          logicalCpus: cpus().length,
          memoryBytes: totalmem(),
          node: process.version,
          samples,
        }),
      );
    } finally {
      db.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});
