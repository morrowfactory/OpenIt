import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import express from "express";
import { afterEach, describe, expect, it } from "vitest";
import {
  CargoSnapshotStore,
  createCargoSnapshotRouter,
  normalizeCargoSnapshot,
} from "./cargoSnapshots";

const temporaryDirectories: string[] = [];
const temporaryServers: Server[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryServers
      .splice(0)
      .map(
        server =>
          new Promise<void>((resolve, reject) =>
            server.close(error => (error ? reject(error) : resolve()))
          )
      )
  );
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map(directory => rm(directory, { recursive: true, force: true }))
  );
});

async function startSnapshotServer(directory: string): Promise<string> {
  const app = express();
  app.use(createCargoSnapshotRouter({ directory }));
  const server = createServer(app);
  temporaryServers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address() as AddressInfo;
  return `http://127.0.0.1:${address.port}`;
}

function validSnapshot() {
  return {
    version: 2,
    mode: "loose",
    products: [
      {
        name: "A款收纳箱",
        sku: "BX-1001",
        l: 520,
        w: 380,
        h: 310,
        q: 420,
        kg: 8.5,
        rotate: true,
        side: true,
        color: "#3478d4",
        group: 1,
        stackable: true,
        maxLayers: 8,
        maxTopKg: 300,
      },
      {
        name: "C款边柜",
        sku: "CB-3012",
        l: 680,
        w: 420,
        h: 760,
        q: 96,
        kg: 22,
        rotate: true,
        side: false,
        color: "#e18b32",
        group: 2,
        stackable: false,
        maxLayers: 1,
        maxTopKg: 0,
      },
    ],
    containerType: "40HQ",
    containerQty: 2,
    looseCargoMaxGapMm: 50,
    priorityGroupMode: "virtual-wall",
    optimizationGoal: "complete-order",
    simulationTimeLimit: "balanced",
    pallet: {
      l: 1200,
      w: 1000,
      h: 1800,
      qty: 20,
      gap: 50,
      packingMode: "mixed-max",
      allowLooseCargo: true,
    },
    result: {
      solverVersion: "loading-strategy/0.5.0",
      loadedByProduct: [420, 80],
      warnings: ["CB-3012 有 16 箱未装入：不可堆叠约束。"],
      metrics: {
        volumeRatio: 0.72,
        weightRatio: 0.31,
        containersUsed: 2,
        maxInternalGapMm: 40,
        minimumSupportRatio: 1,
        containerDiagnostics: [
          {
            containerIndex: 0,
            loadedWeightG: 4_100_000,
            longitudinalCenterOffsetMm: -120,
            lateralCenterOffsetMm: 18,
            continuousDoorFreeMm: 420,
            occupiedLengthMm: 11_612,
          },
          {
            containerIndex: 1,
            loadedWeightG: 1_230_000,
            longitudinalCenterOffsetMm: -820,
            lateralCenterOffsetMm: -12,
            continuousDoorFreeMm: 2_100,
            occupiedLengthMm: 9_932,
          },
        ],
      },
    },
    resultHash: "dsSHcLf6rsqu",
  };
}

describe("cargo snapshot normalization", () => {
  it("keeps every reproducibility input and normalizes the version", () => {
    expect(
      normalizeCargoSnapshot({ ...validSnapshot(), version: 999 })
    ).toEqual(validSnapshot());
  });

  it("upgrades old condition-only snapshots with safe defaults", () => {
    const legacy = validSnapshot() as any;
    legacy.version = 1;
    delete legacy.priorityGroupMode;
    delete legacy.result;
    delete legacy.resultHash;
    legacy.products.forEach((product: any) => {
      delete product.group;
      delete product.stackable;
      delete product.maxLayers;
      delete product.maxTopKg;
    });

    const normalized = normalizeCargoSnapshot(legacy);
    expect(normalized.version).toBe(2);
    expect(normalized.priorityGroupMode).toBe("virtual-wall");
    expect(normalized.products[0]).toMatchObject({
      group: 1,
      stackable: true,
      maxLayers: 99,
      maxTopKg: null,
    });
    expect(normalized.result).toBeNull();
    expect(normalized.resultHash).toBeNull();
  });

  it("rejects unsafe text and out-of-range conditions", () => {
    const unsafe = validSnapshot();
    unsafe.products[0].name = "<script>alert(1)</script>";
    expect(() => normalizeCargoSnapshot(unsafe)).toThrow(/name is invalid/);

    const invalidQuantity = validSnapshot();
    invalidQuantity.containerQty = 21;
    expect(() => normalizeCargoSnapshot(invalidQuantity)).toThrow(
      /containerQty/
    );
  });

  it("preserves optional safety conditions, layout fingerprint, and search summary", () => {
    const input = validSnapshot() as any;
    input.containerSafety = {
      doorWidthMm: 2300,
      doorHeightMm: 2500,
      maxFloorLoadKgM2: 1500,
      maxLongitudinalOffsetMm: 0,
      maxLateralOffsetMm: 250,
    };
    Object.assign(input.pallet, {
      heightMm: 144,
      emptyWeightKg: 25.5,
      maxLoadKg: 1000,
    });
    input.result.layoutFingerprint = "ABCDEF01".repeat(8);
    input.result.search = {
      budgetMs: 120000,
      elapsedMs: 120321.75,
      attempts: 12,
      validCandidates: 8,
      rejectedCandidates: 4,
      bestAttempt: 5,
      strategy: "  maximal-space  ",
      stopReason: "time-limit",
    };
    const normalized = normalizeCargoSnapshot(input);
    expect(normalized.containerSafety).toEqual(input.containerSafety);
    expect(normalized.pallet).toEqual(input.pallet);
    expect(normalized.result?.layoutFingerprint).toBe("abcdef01".repeat(8));
    expect(normalized.result?.search).toEqual({
      ...input.result.search,
      strategy: "maximal-space",
    });
    expect(normalized.resultHash).not.toBe(validSnapshot().resultHash);
    expect(normalizeCargoSnapshot(normalized)).toEqual(normalized);
  });

  it("keeps explicit unknown nulls distinct from absent optional fields", () => {
    const input = validSnapshot() as any;
    input.containerSafety = { doorWidthMm: null, maxFloorLoadKgM2: null };
    Object.assign(input.pallet, { emptyWeightKg: null, maxLoadKg: null });
    input.products[0].maxTopKg = null;
    const normalized = normalizeCargoSnapshot(input);
    expect(normalized.containerSafety).toEqual({
      doorWidthMm: null,
      maxFloorLoadKgM2: null,
    });
    expect(normalized.containerSafety).not.toHaveProperty("doorHeightMm");
    expect(normalized.pallet.emptyWeightKg).toBeNull();
    expect(normalized.pallet.maxLoadKg).toBeNull();
    expect(normalized.pallet).not.toHaveProperty("heightMm");
    expect(normalized.products[0].maxTopKg).toBeNull();
  });

  it("preserves each pallet goal, raw settings and conservative overrides separately", () => {
    const input = validSnapshot();
    input.mode = "pallet";
    Object.assign(input.pallet, {
      edgeMm: 2,
      toleranceMm: 3,
      forkEntry: "short",
      allowStack: true,
      maxTopKg: 145.5,
      conservative: true,
    });
    for (const goal of [
      "complete-order",
      "proportional",
      "max-count",
      "group-sku",
      "min-mixed",
      "volume", // Legacy snapshots kept the disabled goal selector.
      "weight-balance",
    ]) {
      input.optimizationGoal = goal;
      const normalized = normalizeCargoSnapshot(input);
      expect(normalized).toEqual(input);
      expect(normalizeCargoSnapshot(normalized)).toEqual(input);
    }
    expect(() =>
      normalizeCargoSnapshot({ ...validSnapshot(), optimizationGoal: "max-count" })
    ).toThrow("optimizationGoal");
  });

  it("rejects invalid new dimensions, loads, fingerprints, budgets, and search statuses", () => {
    const invalidCases: [string, unknown][] = [
      ["containerSafety", null],
      ["containerSafety", []],
      ["containerSafety.doorWidthMm", 0],
      ["containerSafety.doorHeightMm", -1],
      ["containerSafety.maxFloorLoadKgM2", 0],
      ["containerSafety.maxLateralOffsetMm", -1],
      ["containerSafety.maxLongitudinalOffsetMm", 50001],
      ["pallet.heightMm", 0],
      ["pallet.heightMm", 2001],
      ["pallet.heightMm", null],
      ["pallet.emptyWeightKg", -1],
      ["pallet.maxLoadKg", 0],
      ["pallet.edgeMm", -1],
      ["pallet.toleranceMm", 0.2],
      ["pallet.forkEntry", "other"],
      ["pallet.allowStack", "false"],
      ["pallet.conservative", 1],
      ["pallet.maxTopKg", -1],
      ["result.layoutFingerprint", "abc"],
      ["result.layoutFingerprint", "z".repeat(64)],
      ["result.search", null],
      ["result.search.budgetMs", 120001],
      ["result.search.elapsedMs", 130001],
      ["result.search.attempts", 1.5],
      ["result.search.validCandidates", -1],
      ["result.search.stopReason", "complete"],
    ];
    for (const [field, value] of invalidCases) {
      const input = validSnapshot() as any;
      const parts = field.split(".");
      let target = input;
      for (const key of parts.slice(0, -1)) target = target[key] ??= {};
      target[parts.at(-1)!] = value;
      expect(() => normalizeCargoSnapshot(input), field).toThrow(field);
    }
  });

  it("does not inject new optional fields or change legacy serialization and result hash", () => {
    const legacy = validSnapshot();
    const normalized = normalizeCargoSnapshot(legacy);
    expect(normalized.version).toBe(2);
    expect(normalized.resultHash).toBe("dsSHcLf6rsqu");
    expect(JSON.stringify(normalized)).toBe(JSON.stringify(legacy));
    expect(normalized).not.toHaveProperty("containerSafety");
    expect(normalized.pallet).not.toHaveProperty("heightMm");
    expect(normalized.result).not.toHaveProperty("search");
    expect(normalized.result).not.toHaveProperty("layoutFingerprint");
  });
});

describe("CargoSnapshotStore", () => {
  it("creates a compact deterministic id and restores the same configuration", async () => {
    const directory = await mkdtemp(
      path.join(tmpdir(), "openit-cargo-snapshot-")
    );
    temporaryDirectories.push(directory);
    const store = new CargoSnapshotStore(directory);

    const first = await store.save(validSnapshot());
    const second = await store.save(validSnapshot());

    expect(first.id).toMatch(/^[A-Za-z0-9_-]{12}$/);
    expect(second.id).toBe(first.id);
    expect(await store.get(first.id)).toEqual(validSnapshot());
    expect(
      JSON.parse(
        await readFile(path.join(directory, `${first.id}.json`), "utf8")
      )
    ).toEqual(validSnapshot());
  });

  it("does not allow path traversal ids", async () => {
    const directory = await mkdtemp(
      path.join(tmpdir(), "openit-cargo-snapshot-")
    );
    temporaryDirectories.push(directory);
    const store = new CargoSnapshotStore(directory);
    expect(await store.get("../../secrets")).toBeNull();
  });

  it("caps new public snapshots before they can grow storage without bound", async () => {
    const directory = await mkdtemp(
      path.join(tmpdir(), "openit-cargo-snapshot-capacity-")
    );
    temporaryDirectories.push(directory);
    const store = new CargoSnapshotStore(directory, 1);

    await store.save(validSnapshot());
    await expect(
      store.save({ ...validSnapshot(), containerQty: 3 })
    ).rejects.toThrow(/reached capacity/);
  });
});

describe("cargo snapshot HTTP API", () => {
  it("creates and retrieves a shareable snapshot", async () => {
    const directory = await mkdtemp(
      path.join(tmpdir(), "openit-cargo-snapshot-api-")
    );
    temporaryDirectories.push(directory);
    const baseUrl = await startSnapshotServer(directory);

    const createResponse = await fetch(`${baseUrl}/api/cargo-snapshots`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(validSnapshot()),
    });
    expect(createResponse.status).toBe(201);
    const created = (await createResponse.json()) as {
      id: string;
      resultHash: string;
    };
    expect(created.resultHash).toBe(validSnapshot().resultHash);

    const readResponse = await fetch(
      `${baseUrl}/api/cargo-snapshots/${created.id}`
    );
    expect(readResponse.status).toBe(200);
    expect(readResponse.headers.get("cache-control")).toContain("immutable");
    expect(await readResponse.json()).toEqual(validSnapshot());
  });

  it("rejects oversized public writes before snapshot processing", async () => {
    const directory = await mkdtemp(
      path.join(tmpdir(), "openit-cargo-snapshot-api-")
    );
    temporaryDirectories.push(directory);
    const baseUrl = await startSnapshotServer(directory);

    const response = await fetch(`${baseUrl}/api/cargo-snapshots`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ padding: "x".repeat(50 * 1024) }),
    });

    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({
      error: "Cargo snapshot is too large",
    });
  });
});
