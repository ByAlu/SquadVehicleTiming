"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { gzipSync } = require("node:zlib");
const AutoPath = require("../auto-path.js");
const Collision = require("../collision.js");
const Terrain = require("../terrain.js");
const LayeredTerrain = require("../layered-terrain.js");

test("stacked crossings keep the deck and underpass separate and apply vehicle headroom", () => {
  const columns = 9;
  const grid = { columns, rows: columns };
  const terrain = { grid, surfaces: [{ type: "Dirt" }, { type: "Concrete" }],
    rows: Array.from({ length: columns }, (_, y) =>
      Array.from({ length: columns }, () => [y === 4 ? 40 : 0, 0, 0, y === 4 ? 1 : 0])) };
  const collision = { grid, rows: Array.from({ length: columns }, (_, y) => y === 4 ? "........." : "####.####"),
    surfaceLayers: { surfaces: terrain.surfaces, cells: { 40: [[0, 0, 0, 0, 250, 0], [40, 0, 0, 1, null, 0]] } } };
  const point = (x, y, layer) => ({ x: (x + 0.5) / columns, y: (y + 0.5) / columns, layer });
  const options = { collision, speedKmh: 40, vehicleWidth: 0.8, vehicleHeight: 2.2 };
  const lower = [point(4, 0), point(4, 8)];
  const upper = [point(0, 4), point(8, 4)];
  assert.ok(AutoPath.find(...lower, terrain, 9, 9, options)?.direct);
  assert.ok(AutoPath.find(...upper, terrain, 9, 9, options)?.direct);
  assert.equal(AutoPath.find(...lower, terrain, 9, 9, { ...options, vehicleHeight: 2.8 }), null);
  assert.ok(AutoPath.find(...upper, terrain, 9, 9, { ...options, vehicleHeight: 2.8 })?.direct);
  assert.equal(AutoPath.find(point(4, 4, 0), point(4, 4, 1), terrain, 9, 9, options), null);
  assert.equal(AutoPath.find(lower[0], upper[1], terrain, 9, 9, options), null);
  const graph = LayeredTerrain.create(terrain, collision, 9, 9, options);
  assert.deepEqual(new Set(graph.sample(lower).pieces.map(({ surface }) => surface.type)), new Set(["Dirt"]));
  assert.deepEqual(new Set(graph.sample(upper).pieces.map(({ surface }) => surface.type)), new Set(["Concrete"]));

  collision.surfaceLayers.cells[40][0][5] = 200;
  assert.equal(graph.path(lower), "water");
  assert.equal(graph.path(upper), "clear");
  assert.ok(AutoPath.find(...upper, terrain, 9, 9, options)?.direct);
});

test("layer-aware detours can follow ramps even when the local floor index changes", async () => {
  const grid = { columns: 5, rows: 3, columnSpacingMeters: 1, rowSpacingMeters: 1 };
  const terrain = { grid, surfaces: [{ type: "Dirt" }], rows: [
    [[0, 0, 0, 0], [3, 0, 0, 0], [6, 0, 0, 0], [9, 0, 0, 0], [12, 0, 0, 0]],
    [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [12, 0, 0, 0]],
    Array(5).fill([0, 0, 0, 0]),
  ] };
  const collision = { grid, rows: [".....", ".###.", "#####"],
    surfaceLayers: { surfaces: terrain.surfaces, cells: { 4: [[0, 0, 0, 0, 110, 0], [12, 0, 0, 0, null, 0]] } } };
  const start = { x: 0.1, y: 0.5 };
  const end = { x: 0.9, y: 0.5 };
  const options = { collision, speedKmh: 32, vehicleHeight: 1.8 };
  const result = AutoPath.find(start, end, terrain, 5, 3, options);
  assert.ok(result?.via.some(({ layer }) => layer === 1));
  assert.equal(result.direct, false);
  const graph = LayeredTerrain.create(terrain, collision, 5, 3, options);
  assert.equal(graph.path([start, ...result.via, end]), "clear");
  assert.deepEqual(await AutoPath.findAsync(start, end, terrain, 5, 3, options), result);
  const controller = new AbortController();
  const pending = AutoPath.findAsync(start, end, terrain, 5, 3, { ...options, signal: controller.signal });
  controller.abort();
  assert.equal(await pending, null);
});

test("layered auto-routing can reach a destination past 200,000 cells", async () => {
  const columns = 200001;
  const grid = { columns, rows: 2 };
  const terrain = { grid: { columns: 1, rows: 1 }, rows: [[[0, 0, 0, 0]]], surfaces: [{ type: "Asphalt" }] };
  const collision = { grid, rows: [`.${"#".repeat(columns - 2)}.`, ".".repeat(columns)],
    surfaceLayers: { surfaces: [], cells: {} } };
  const start = { x: 0.5 / columns, y: 0.25 };
  const end = { x: (columns - 0.5) / columns, y: 0.25 };
  const options = { collision, speedKmh: 60 };
  const result = await AutoPath.findAsync(start, end, terrain, columns, 2, options);

  assert.equal(result?.direct, false);
  const graph = LayeredTerrain.create(terrain, collision, columns, 2, options);
  assert.equal(graph.path([start, ...result.via, end]), "clear");

  const controller = new AbortController();
  const pending = AutoPath.findAsync(start, end, terrain, columns, 2, { ...options, signal: controller.signal });
  setTimeout(() => controller.abort(), 0);
  assert.equal(await pending, null);
});

test("auto-routing finds a clear detour through the Logar Valley compound", async (t) => {
  const name = "Logar Valley";
  useMapFiles(t, name);
  const [terrain, collision] = await Promise.all([Terrain.load({ name }), Collision.load({ name })]);
  const width = terrain.grid.columns * terrain.grid.columnSpacingMeters;
  const height = terrain.grid.rows * terrain.grid.rowSpacingMeters;
  const start = { x: 0.49510064, y: 0.39804176 };
  const end = { x: 0.50283553, y: 0.47882778 };
  assert.equal(Collision.segment(start, end, collision), "blocked");
  assert.equal(Collision.segment(start, start, collision), "clear");
  assert.equal(Collision.segment(end, end, collision), "clear");
  for (const tracked of [false, true]) {
    const result = AutoPath.find(start, end, terrain, width, height, { tracked, speedKmh: 65, collision });
    assert.ok(result?.via.length);
    assert.equal(result.direct, false);
    assert.equal(Collision.path([start, ...result.via, end], collision), "clear");
  }
});

test("auto-routing sends wider vehicles through a wider opening", () => {
  const grid = { columns: 9, rows: 9 };
  const cell = [0, 0, 0, 0];
  const terrain = { grid, rows: Array.from({ length: 9 }, () => Array(9).fill(cell)), surfaces: [{ type: "Dirt" }] };
  const collision = { grid, rows: Array.from({ length: 9 }, (_, row) =>
    row === 2 || (row >= 5 && row <= 7) ? "........." : "....#....") };
  const start = { x: 1.5 / 9, y: 2.5 / 9 };
  const end = { x: 7.5 / 9, y: 2.5 / 9 };
  const options = { tracked: false, speedKmh: 60, collision };

  assert.equal(AutoPath.find(start, end, terrain, 9, 9, { ...options, vehicleWidth: 0.8 })?.direct, true);
  const vehicleWidth = 2.2;
  const route = AutoPath.find(start, end, terrain, 9, 9, { ...options, vehicleWidth });
  assert.ok(route?.via.length);
  assert.equal(route.direct, false);
  assert.ok(route.via.some(({ y }) => y >= 5 / 9));
  const footprint = Collision.clearance(collision, 9, 9, vehicleWidth);
  assert.equal(Collision.path([start, ...route.via, end], collision, null, footprint), "clear");
});

test("auto-routing avoids deep water and uses the clear crossing", () => {
  const grid = { columns: 5, rows: 5 };
  const cell = [0, 0, 0, 0];
  const terrain = { grid, rows: Array.from({ length: 5 }, () => Array(5).fill(cell)), surfaces: [{ type: "Dirt" }] };
  const collision = {
    grid,
    rows: Array(5).fill("....."),
    water: { grid, rows: ["..#..", ".....", "..#..", "..#..", "..#.."] },
  };
  const start = { x: 0.1, y: 0.5 };
  const end = { x: 0.9, y: 0.5 };
  const options = { tracked: false, speedKmh: 65, collision };
  const result = AutoPath.find(start, end, terrain, 20, 20, options);
  assert.equal(result?.direct, false);
  assert.ok(result.via.length);
  assert.equal(Collision.path([start, ...result.via, end], collision.water), "clear");
  assert.equal(AutoPath.find(start, { x: 0.5, y: 0.5 }, terrain, 20, 20, options), null);

  collision.water.rows[1] = "..#..";
  assert.equal(AutoPath.find(start, end, terrain, 20, 20, options), null);
});

test("auto-routing falls back to mapped water when depth data is unavailable", () => {
  const grid = { columns: 3, rows: 1 };
  const land = [0, 0, 0, 0];
  const water = [0, 0, 0, 1];
  const terrain = { grid, rows: [[land, water, land]], surfaces: [{ type: "Dirt" }, { type: "Water" }] };
  const collision = { grid, rows: ["..."], water: null };
  const start = { x: 0.1, y: 0.5 };
  const end = { x: 0.9, y: 0.5 };
  assert.equal(AutoPath.find(start, end, terrain, 12, 4, { tracked: false, speedKmh: 65, collision }), null);
});

test("measured water depth allows a ground route through a shallow Water surface", () => {
  const grid = { columns: 4, rows: 1 };
  const land = [0, 0, 0, 0];
  const water = [0, 0, 0, 1];
  const terrain = { grid, rows: [[land, water, land, water]], surfaces: [{ type: "Dirt" }, { type: "Water" }] };
  const collision = { grid, rows: ["...."], water: { grid, rows: ["...#"] } };
  const start = { x: 0.125, y: 0.5 };
  const shore = { x: 0.625, y: 0.5 };
  const deep = { x: 0.875, y: 0.5 };
  const options = { tracked: false, speedKmh: 65, collision };

  const mask = Collision.waterGrid(terrain, collision);
  assert.equal(Collision.path([start, shore], mask), "clear");
  assert.equal(Collision.path([start, deep], mask), "blocked");
  assert.equal(AutoPath.find(start, shore, terrain, 16, 4, options)?.direct, true);
  assert.equal(AutoPath.find(start, deep, terrain, 16, 4, options), null);
  assert.equal(AutoPath.find(start, deep, terrain, 16, 4, { ...options, waterSpeedKmh: 10 })?.direct, true);

  const timedWater = Collision.waterGrid(terrain, collision, true);
  const shallow = Terrain.sampleRoute([start, shore], 16, 4, terrain, null, timedWater);
  assert.equal(shallow.waterMeters, 0);
  assert.ok(shallow.pieces.some((piece) => piece.surface?.type === "Water" && !piece.water));
});

test("a depth scan with no deep water takes precedence over terrain Water", async (t) => {
  const grid = { columns: 1, rows: 1 };
  const terrain = { grid, rows: [[[0, 0, 0, 0]]], surfaces: [{ type: "Water" }] };
  global.document = {
    createElement: () => ({ remove() {} }),
    head: {
      append(element) {
        element.collisionData = { map: "Test", schemaVersion: 1, grid, rows: ["."] };
        element.onload();
      },
    },
  };
  t.after(() => { delete global.document; });
  const depths = gzipSync(Uint8Array.of(120)).toString("base64");
  const collision = await Collision.load({ name: "Test" }, [1, 1], [1, 1, depths]);

  assert.deepEqual(Collision.waterGrid(terrain, collision).rows, ["."]);
  assert.equal(Terrain.wadingDepthAt(0.5, 0.5, collision.wadingWater), 120);
  assert.equal(AutoPath.find({ x: 0.25, y: 0.5 }, { x: 0.75, y: 0.5 }, terrain, 4, 4, {
    tracked: false, speedKmh: 65, collision,
  })?.direct, true);
});

test("auto-routing can detour around a slow but passable ford", () => {
  const grid = { columns: 5, rows: 3 };
  const land = [0, 0, 0, 0];
  const terrain = { grid, rows: Array.from({ length: 3 }, () => Array(5).fill(land)), surfaces: [{ type: "Asphalt" }] };
  const collision = { grid, rows: [".....", ".....", "....."], wadingWater: { grid, rows: [".....", ".###.", "....."] } };
  const start = { x: 0.1, y: 0.5 };
  const end = { x: 0.9, y: 0.5 };
  const options = { tracked: false, speedKmh: 65, collision };
  const result = AutoPath.find(start, end, terrain, 50, 30, options);

  assert.equal(result?.direct, true);
  assert.ok(result.via.some(({ y }) => y !== start.y));
  const crossing = Terrain.sampleRoute([start, end], 50, 30, terrain, null, null, collision.wadingWater);
  const conditions = Terrain.drivingConditions(crossing.pieces, false);
  assert.ok(conditions.some((piece) => piece.speedLimitKmh === 14));
  assert.ok(conditions.some((piece) => piece.speedLimitKmh === Infinity));
});

test("auto-routing considers the gear allowed by the sampled wading depth", () => {
  const grid = { columns: 5, rows: 3 };
  const land = [0, 0, 0, 0];
  const terrain = { grid, rows: Array.from({ length: 3 }, () => Array(5).fill(land)), surfaces: [{ type: "Asphalt" }] };
  const depths = new Uint8Array(15);
  const collision = { grid, rows: [".....", ".....", "....."], wadingWater: { grid, depths } };
  const profile = { radiusMeters: 0.5, speedLimitKmh: 60, gears: [{ ratio: 40, limitRpm: 3000 }, { ratio: 10, limitRpm: 3000 }] };
  const start = { x: 0.1, y: 0.5 };
  const end = { x: 0.9, y: 0.5 };
  const options = { tracked: false, speedKmh: 60, collision, profile };

  depths.fill(100, 6, 9);
  assert.deepEqual(AutoPath.find(start, end, terrain, 50, 30, options), { direct: true, via: [] });
  depths.fill(101, 6, 9);
  const result = AutoPath.find(start, end, terrain, 50, 30, options);
  assert.equal(result?.direct, true);
  assert.ok(result.via.some(({ y }) => y !== start.y));
});

test("amphibious routing crosses water without ground support and still avoids mapped blockers", () => {
  const grid = { columns: 5, rows: 3 };
  const cell = [0, 0, 0, 0];
  const terrain = { grid, rows: Array.from({ length: 3 }, () => Array(5).fill(cell)), surfaces: [{ type: "Dirt" }] };
  const collision = {
    grid,
    rows: [".???.", ".?#?.", ".???."],
    water: { grid, rows: [".###.", ".###.", ".###."] },
  };
  const start = { x: 0.1, y: 0.5 };
  const end = { x: 0.9, y: 0.5 };
  const options = { tracked: false, speedKmh: 60, collision };
  assert.equal(AutoPath.find(start, end, terrain, 50, 30, options), null);
  const result = AutoPath.find(start, end, terrain, 50, 30, { ...options, waterSpeedKmh: 10 });
  assert.equal(result?.direct, false);
  const path = [start, ...result.via, end];
  assert.equal(Collision.path(path, collision, collision.water), "clear");
  const water = Terrain.sampleRoute(path, 50, 30, terrain, null, collision.water);
  assert.ok(water.waterMeters > 0);
  assert.ok(Terrain.drivingConditions(water.pieces, false).some((piece) => piece.water && piece.grade === 0));

  const afloat = { x: 0.3, y: 0.5 };
  assert.equal(AutoPath.find(start, afloat, terrain, 50, 30, { ...options, waterSpeedKmh: 10 })?.direct, true);
});

test("amphibious auto-routing rejects a steep bank above unsampled water", () => {
  const grid = { columns: 2, rows: 1 };
  const terrain = { grid, rows: [[[0, 600, 0, 0], null]], surfaces: [{ type: "Dirt" }] };
  const collision = { grid, rows: [".?"], water: { grid, rows: [".#"] } };
  const options = { tracked: false, speedKmh: 60, waterSpeedKmh: 10, collision };
  assert.equal(AutoPath.find({ x: 0.25, y: 0.5 }, { x: 0.75, y: 0.5 }, terrain, 8, 4, options), null);
});

function useMapFiles(t, name) {
  const directory = path.join(__dirname, "../maps", name);
  global.document = {
    createElement: () => ({ remove() {} }),
    head: {
      append(element) {
        const context = { document: { currentScript: element } };
        vm.runInNewContext(fs.readFileSync(path.join(directory, path.basename(element.src)), "utf8"), context);
        element.onload();
      },
    },
  };
  t.after(() => { delete global.document; });
}

function loadMapCollision(t, name) {
  useMapFiles(t, name);
  const script = { window: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../water-data.js"), "utf8"), script);
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../wading-water-data.js"), "utf8"), script);
  return Collision.load({ name }, script.window.squadWaterData[name], script.window.squadWadingWaterData[name]);
}

test("Belaya samples the rail bridge deck and connects the southwest tunnel entrance", async (t) => {
  const name = "Belaya Pass";
  const collision = await loadMapCollision(t, name);
  const terrain = await Terrain.load({ name });
  const { columns, rows, columnSpacingMeters, rowSpacingMeters } = collision.grid;
  const width = columns * columnSpacingMeters;
  const height = rows * rowSpacingMeters;
  const center = (column, row, layer) => ({ x: (column + 0.5) / columns, y: (row + 0.5) / rows, layer });
  const options = { collision, speedKmh: 55, vehicleWidth: 2.3, vehicleHeight: 2.2 };
  const graph = LayeredTerrain.create(terrain, collision, width, height, options);

  await t.test("SDK paint classifies the terrain and the ground below the bridge", () => {
    for (const [column, row, type] of [[100, 100, "Snow"], [1357, 1452, "Mud"]]) {
      const cell = Terrain.cellAt(terrain, column, row);
      assert.equal(terrain.surfaces[cell[3]].type, type);
      assert.equal(terrain.surfaces[cell[3]].materialSource, "landscape-layer");
    }
    const [ground, deck] = graph.levels(center(1267, 1540));
    assert.equal(ground.surface.type, "Mud");
    assert.equal(ground.surface.materialSource, "landscape-layer");
    assert.equal(deck.surface.type, "Wood");
  });

  await t.test("shallow water beside the road bridge leaves the barriers and rocks blocked", () => {
    const upper = { at: (column, row) => collision.surfaceLayers.cells[row * columns + column]?.at(-1) };
    const label = (point) => Collision.overlayLabelAt(point.x, point.y, collision, collision.water, upper);
    for (const [column, row] of [[1537, 1485], [1623, 1482]]) {
      const point = center(column, row);
      const depth = Terrain.wadingDepthInCell(collision.wadingWater, column, row);
      assert.ok(depth >= 10 && depth < 150);
      assert.equal(label(point), "Clear ground");
      assert.equal(graph.status(graph.at(point)), "clear");
    }
    assert.equal(label(center(1562, 1486)), "Solid obstacle");
    assert.equal(label(center(1595, 1470)), "Solid obstacle");
  });

  await t.test("a 2.62 m vehicle crosses the open rail bridge lane", () => {
    const [ground, deck] = graph.levels(center(1275, 1527));
    assert.ok(ground?.blocked);
    assert.ok(deck && !deck.blocked);
    assert.ok(deck.elevation - ground.elevation > 30);
    assert.equal(graph.status(graph.at(center(1267, 1540))), "blocked");

    assert.equal(graph.status(graph.at(center(1231, 1570))), "blocked");
    const [riverbed, seam] = graph.levels(center(1275, 1540));
    assert.ok(seam && !seam.blocked);
    assert.ok(seam.elevation - riverbed.elevation > 30);

    const start = center(1297, 1508);
    const end = center(1231, 1583);
    const vehicle = { ...options, vehicleWidth: 2.62 };
    const route = AutoPath.find(start, end, terrain, width, height, vehicle);
    assert.ok(route?.via.some(({ x, y }) => Math.hypot(x * columns - 1277.5, y * rows - 1540.5) < 6));
    const vehicleGraph = LayeredTerrain.create(terrain, collision, width, height, vehicle);
    assert.equal(vehicleGraph.path([start, ...route.via, end]), "clear");
  });

  await t.test("a 2.62 m vehicle crosses the smaller wooden bridge above the riverbed", () => {
    const [riverbed, deck] = graph.levels(center(871, 1628));
    assert.equal(deck?.surface.type, "Wood");
    assert.equal(deck.blocked, false);
    assert.ok(deck.elevation - riverbed.elevation > 30);

    const start = center(887, 1611);
    const end = center(862, 1642);
    const vehicle = { ...options, vehicleWidth: 2.62 };
    const vehicleGraph = LayeredTerrain.create(terrain, collision, width, height, vehicle);
    const route = AutoPath.find(start, end, terrain, width, height, vehicle);
    assert.ok(route);
    const points = [start, ...route.via, end];
    let deckMeters = 0;
    for (let i = 1; i < points.length; i++) {
      const [from, to] = [points[i - 1], points[i]];
      const meters = Math.hypot((to.x - from.x) * width, (to.y - from.y) * height);
      assert.equal(vehicleGraph.segment(from, to, (floor, fraction) => {
        if (floor.surface?.type === "Wood" && Math.abs(floor.elevation - deck.elevation) < 5) {
          deckMeters += meters * fraction;
        }
      }), "clear");
    }
    assert.ok(deckMeters > 20);
  });

  await t.test("the lower route enters from the southwest", () => {
    const start = center(1357, 1452, 0);
    const end = center(1380, 1431, 0);
    assert.equal(graph.segment(start, end), "clear");
    assert.equal(AutoPath.find(start, end, terrain, width, height, options)?.direct, true);
  });
});

test("Anvil blocks low cliff rocks and boulders that overlap the vehicle footprint", async (t) => {
  const name = "Anvil";
  const collision = await loadMapCollision(t, name);
  const terrain = await Terrain.load({ name });
  const { columns, rows, columnSpacingMeters, rowSpacingMeters } = collision.grid;
  const width = columns * columnSpacingMeters;
  const height = rows * rowSpacingMeters;
  const graph = LayeredTerrain.create(terrain, collision, width, height);
  const center = (column, row) => ({ x: (column + 0.5) / columns, y: (row + 0.5) / rows });

  for (const [column, row] of [[529, 28], [528, 29], [700, 641], [2334, 647]]) {
    const point = center(column, row);
    assert.equal(Collision.overlayLabelAt(point.x, point.y, collision), "Solid obstacle", `${column}, ${row}`);
    assert.equal(graph.status(graph.at(point)), "blocked", `${column}, ${row}`);
  }
  const clear = center(2323, 649);
  assert.equal(Collision.overlayLabelAt(clear.x, clear.y, collision), "Clear ground");
  assert.equal(graph.status(graph.at(clear)), "clear");

  const stacked = center(273, 668);
  const floors = collision.surfaceLayers.cells[668 * columns + 273];
  for (const [layer, label, status] of [[0, "Solid obstacle", "blocked"], [1, "Clear ground", "clear"]]) {
    const overlay = { at: () => floors[layer] };
    assert.equal(Collision.overlayLabelAt(stacked.x, stacked.y, collision, collision.water, overlay), label);
    assert.equal(graph.status(graph.at({ ...stacked, layer })), status);
  }
});

test("Yehorivka marks the verified barns, house, and walls as obstacles", async (t) => {
  const collision = await loadMapCollision(t, "Yehorivka");
  const center = (column, row) => ({ x: (column + 0.5) / 6351, y: (row + 0.5) / 6350 });
  for (const [column, row] of [[3244, 3788], [3706, 3920], [3189, 3784], [3385, 3892], [3360, 3935]]) {
    const point = center(column, row);
    assert.equal(Collision.overlayLabelAt(point.x, point.y, collision), "Solid obstacle", `${column}, ${row}`);
    assert.equal(Collision.segment(point, point, collision), "blocked", `${column}, ${row}`);
  }
  const openCell = center(3309, 3912);
  assert.equal(Collision.segment(openCell, openCell, collision), "clear");
});

test("Black Coast ignores both staging barriers and detects overlapping physical obstacles", async (t) => {
  const collision = await loadMapCollision(t, "Black Coast");
  for (const [column, row, blocked] of [
    [3326, 702, false], [3339, 702, true],
    [2590, 2950, false], [2592, 2949, true], [2603, 2948, true],
    [1846, 2761, true], // Concrete shed with low headroom.
    [2847, 1859, true], // Enclosed apartment interior.
    [2431, 2937, true], // Enclosed industrial office interior.
    [1822, 1470, true], // Low wall in the northwest village.
    [1847, 1402, true], // Office interior next to sampled ground clearance.
    [2002, 2596, false], // Open space under the Torpedo Factory roof.
  ]) {
    const point = { x: (column + 0.5) / 4600, y: (row + 0.5) / 4600 };
    assert.equal(Collision.overlayLabelAt(point.x, point.y, collision), blocked ? "Solid obstacle" : "Clear ground", `${column}, ${row}`);
    assert.equal(Collision.segment(point, point, collision), blocked ? "blocked" : "clear", `${column}, ${row}`);
  }
  const floor = collision.surfaceLayers.cells[1403 * 4600 + 1850][0];
  assert.equal(floor[4], 0);
  assert.equal(Collision.overlayLabelAt(1850.5 / 4600, 1403.5 / 4600, collision, undefined,
    { at: () => floor }), "Solid obstacle");
});

test("the Al Basrah ford limits the CTM131 to first gear over a non-Water terrain sample", async (t) => {
  const name = "Al Basrah";
  const collision = await loadMapCollision(t, name);
  const terrain = await Terrain.load({ name });
  const { columns, rows, columnSpacingMeters, rowSpacingMeters } = collision.grid;
  const start = { x: 0.55925, y: 0.7325 };
  const end = { x: 0.55975, y: start.y };
  const water = Collision.waterGrid(terrain, collision);

  assert.equal(Collision.segment(start, end, collision), "clear");
  assert.equal(Collision.segment(start, end, water), "clear");
  const crossing = Terrain.sampleRoute([start, end], columns * columnSpacingMeters, rows * rowSpacingMeters,
    terrain, null, water, collision.wadingWater);
  const catalog = { window: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../vehicles/catalog.js"), "utf8"), catalog);
  const truck = catalog.window.squadVehicles.find(({ name, faction }) => name === "CTM131 Transport QJY88" && faction === "PLA");
  const profile = truck.drivingProfiles[0];
  const [sample] = crossing.pieces;
  assert.ok(sample.surface);
  assert.notEqual(sample.surface.type, "Water");
  assert.equal(Terrain.wadingGear(sample.wadingDepthCm, profile), 1);
  assert.equal(Terrain.drivingConditions(crossing.pieces, false, profile)[0].speedLimitKmh, 14);
});

test("Black Coast keeps bridge structures solid and routes over the ramp under the southern bridge", async (t) => {
  const name = "Black Coast";
  const collision = await loadMapCollision(t, name);
  const terrain = await Terrain.load({ name });
  const { columns, rows, columnSpacingMeters, rowSpacingMeters } = collision.grid;
  const width = columns * columnSpacingMeters;
  const height = rows * rowSpacingMeters;
  const center = (column, row, layer) => ({ x: (column + 0.5) / columns, y: (row + 0.5) / rows, layer });
  const options = { collision, speedKmh: 55, vehicleWidth: 2.62, vehicleHeight: 2.2 };
  const graph = LayeredTerrain.create(terrain, collision, width, height, options);

  for (const [column, row, maxDeckHeight] of [[2383, 1325, 200], [2180, 1941, 85]]) {
    const floors = graph.levels(center(column, row));
    assert.ok(floors.length >= 2);
    assert.ok(floors.at(-1).elevation < maxDeckHeight);
  }
  assert.equal(graph.status(graph.at(center(2386, 1328))), "blocked");
  assert.equal(graph.status(graph.at(center(2186, 1940, 0))), "blocked");

  const start = center(2190, 1912, 0);
  const end = center(2210, 1932, 0);
  const route = AutoPath.find(start, end, terrain, width, height, options);
  assert.ok(route);
  const points = [start, ...route.via, end];
  let rampMeters = 0;
  for (let i = 1; i < points.length; i++) {
    const [from, to] = [points[i - 1], points[i]];
    const meters = Math.hypot((to.x - from.x) * width, (to.y - from.y) * height);
    assert.equal(graph.segment(from, to, (floor, part) => {
      if (floor.surface?.source === "geometry" && floor.elevation < 4) rampMeters += meters * part;
    }), "clear");
  }
  assert.ok(rampMeters > 4);
});

test("Black Coast water data blocks cells the vehicle collision scan marked clear", async (t) => {
  const name = "Black Coast";
  const collision = await loadMapCollision(t, name);
  const terrain = await Terrain.load({ name });
  const shore = { x: 0.555, y: 0.8 };
  const water = { x: 0.255, y: 0.8 };
  const mask = Collision.waterGrid(terrain, collision);
  const width = terrain.grid.columns * terrain.grid.columnSpacingMeters;
  const height = terrain.grid.rows * terrain.grid.rowSpacingMeters;
  assert.equal(Collision.segment(shore, shore, collision), "clear");
  assert.equal(Collision.segment(shore, shore, mask), "clear");
  assert.equal(Collision.segment(water, water, collision), "clear");
  assert.equal(Collision.segment(water, water, mask), "blocked");
  assert.equal(AutoPath.find(shore, water, terrain, width, height, { tracked: false, speedKmh: 65, collision }), null);
});

test("Harju samples the dry tracks and bridge deck above the ocean collider", async (t) => {
  const collision = await loadMapCollision(t, "Harju");
  const { columns, rows } = collision.grid;
  for (const [column, row] of [[2338, 1610], [2342, 1614], [2318, 1578], [2438, 1598],
    [2466, 1582], [2490, 1570], [2582, 1526]]) {
    const point = { x: (column + 0.5) / columns, y: (row + 0.5) / rows };
    assert.notEqual(Collision.segment(point, point, collision), "unknown", `${column}, ${row}`);
    assert.equal(Collision.segment(point, point, collision.water), "clear", `${column}, ${row}`);
    assert.equal(collision.wadingWater.depths[row * columns + column], 0, `${column}, ${row}`);
  }
  const river = { x: 2482.5 / columns, y: 1622.5 / rows };
  assert.equal(Collision.overlayLabelAt(river.x, river.y, collision), "Deep water");
  assert.equal(Collision.segment(river, river, collision.water), "blocked");
});

test("Harju routes across the 1 m bridge deck while retaining handrail collisions", async (t) => {
  const name = "Harju";
  const collision = await loadMapCollision(t, name);
  const terrain = await Terrain.load({ name });
  const { columns, rows, columnSpacingMeters, rowSpacingMeters } = collision.grid;
  assert.equal(columnSpacingMeters, 1);
  assert.equal(rowSpacingMeters, 1);
  const center = (column, row) => ({ x: (column + 0.5) / columns, y: (row + 0.5) / rows });
  const deck = center(2466, 1582);
  const rail = center(2466, 1578);
  assert.equal(Collision.overlayLabelAt(deck.x, deck.y, collision), "Clear ground");
  assert.equal(Collision.overlayLabelAt(rail.x, rail.y, collision), "Solid obstacle");
  assert.equal(Collision.segment(deck, rail, collision), "blocked");

  const start = center(2390, 1600);
  const end = center(2546, 1550);
  const route = AutoPath.find(start, end, terrain, columns * columnSpacingMeters, rows * rowSpacingMeters,
    { tracked: false, speedKmh: 60, collision });
  assert.ok(route?.via.length);
  assert.equal(Collision.path([start, ...route.via, end], collision), "clear");
  assert.equal(Collision.path([start, ...route.via, end], collision.water), "clear");
  assert.ok(route.via.some(({ x, y }) => Math.hypot((x - deck.x) * columns, (y - deck.y) * rows) < 4));

  const straight = [center(2430, 1597), center(2500, 1568)];
  assert.equal(Collision.path(straight, collision), "clear");
  assert.equal(Collision.path(straight, collision.water), "clear");

  await t.test("the ASLAV can detour under the eastern bridge", async () => {
    const start = { x: 0.6697566361178486, y: 0.38543254886000616 };
    const end = { x: 0.69702148850336, y: 0.3683367494636855 };
    const width = columns * columnSpacingMeters;
    const height = rows * rowSpacingMeters;
    const options = { collision, speedKmh: 102.22, waterSpeedKmh: 14.8, vehicleWidth: 2.62, vehicleHeight: 2 };
    const graph = LayeredTerrain.create(terrain, collision, width, height, options);
    const [riverbed, deck] = graph.levels(center(2749, 1522));
    assert.ok(riverbed.water && !riverbed.blocked);
    assert.equal(deck.surface.type, "Asphalt");
    const result = await AutoPath.findAsync(start, end, terrain, width, height, options);
    assert.ok(result?.via.length);
    const points = [start, ...result.via, end];
    assert.equal(graph.path(points), "clear");
    assert.ok(graph.sample(points).waterMeters >= 130);
    let passedUnderDeck = false;
    for (let i = 1; i < points.length; i++) {
      graph.segment(points[i - 1], points[i], (floor) => {
        if (floor.water && floor.clearance > 0) passedUnderDeck = true;
      });
    }
    assert.ok(passedUnderDeck);
  });
});

test("Gorodok allows a ford below the 150 cm water threshold", async (t) => {
  const name = "Gorodok";
  const collision = await loadMapCollision(t, name);
  const terrain = await Terrain.load({ name });
  const { columns, rows, columnSpacingMeters, rowSpacingMeters } = collision.grid;
  const start = { x: 946.5 / 1016, y: 137.5 / 1016 };
  const end = { x: 948.5 / 1016, y: start.y };

  assert.equal(Collision.segment(start, end, Collision.waterGrid(terrain, collision)), "clear");
  assert.equal(AutoPath.find(start, end, terrain, columns * columnSpacingMeters, rows * rowSpacingMeters, {
    tracked: false, speedKmh: 65, collision,
  })?.direct, true);
});

test("Tallil Outskirts permits ground routing through a shallow crossing", async (t) => {
  const name = "Tallil Outskirts";
  const collision = await loadMapCollision(t, name);
  const terrain = await Terrain.load({ name });
  const { columns, rows, columnSpacingMeters, rowSpacingMeters } = collision.grid;
  const start = { x: 497.5 / 1171, y: 106.5 / 1170 };
  const end = { x: 505.5 / 1171, y: start.y };
  const mask = Collision.waterGrid(terrain, collision);

  assert.ok(mask.rows.every((row) => !row.includes("#")));
  assert.equal(Collision.segment(start, end, collision), "clear");
  assert.equal(Collision.segment(start, end, mask), "clear");
  assert.equal(AutoPath.find(start, end, terrain, columns * columnSpacingMeters, rows * rowSpacingMeters, {
    tracked: false, speedKmh: 65, collision,
  })?.direct, true);
});
