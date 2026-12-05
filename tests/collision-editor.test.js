"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const vm = require("node:vm");
const Collision = require("../collision.js");
const { editCollisionCells, undoCollisionCells, serializeCollision } = require("../tools/collision-editor.js");

function exportedCollision(data) {
  const script = {};
  vm.runInNewContext(serializeCollision(data), { document: { currentScript: script } });
  return script.collisionData;
}

test("adding and removing blockers updates the grid used by route checks", () => {
  const data = { grid: { columns: 4, rows: 1 }, rows: ["..#?"], water: { rows: ["#..."] } };
  const start = { x: 0.3, y: 0.5 };
  const end = { x: 0.6, y: 0.5 };
  const selection = { left: 1, top: 0, right: 4, bottom: 1 };

  const removed = editCollisionCells(data, selection, false, false);
  assert.equal(Collision.segment(start, end, data), "clear");
  const added = editCollisionCells(data, selection, true, false);
  assert.equal(Collision.segment(start, end, data), "blocked");
  assert.equal(data.rows[0], ".##?");
  assert.equal(data.water.rows[0], "#...");
  assert.equal(exportedCollision(data).water, undefined);
  undoCollisionCells(added);
  undoCollisionCells(removed);
  assert.equal(data.rows[0], "..#?");
});

test("changing a stacked floor exports its clearance and preserves the other floor", () => {
  const lower = [10, 0, 0, 0, 150, 200];
  const upper = [50, 0, 0, 0, null, 0];
  const data = { grid: { columns: 1, rows: 1 }, rows: ["#"], surfaceLayers: { cells: { 0: [lower, upper] } } };
  const selection = { left: 0, top: 0, right: 1, bottom: 1 };

  const removed = editCollisionCells(data, selection, false, true);
  editCollisionCells(data, selection, true, false);
  assert.equal(lower[4], null);
  assert.equal(lower[5], 200);
  assert.equal(upper[4], 0);
  assert.equal(data.rows[0], "#");
  const exported = exportedCollision(data);
  assert.equal(exported.surfaceLayers.cells[0][0][4], null);
  assert.equal(exported.surfaceLayers.cells[0][1][4], 0);
  undoCollisionCells(removed);
  assert.equal(lower[4], 150);
});

test("editing across a detail boundary saves coarse and fine cells at their original resolutions", () => {
  const source = {
    grid: { columns: 3, rows: 1 }, rows: ["..."],
    detail: { scale: 2, rows: ["..", ".."] },
  };
  const data = {
    source, grid: { columns: 6, rows: 2 }, rows: ["......", "......"],
    detailBounds: { left: 2, top: 0, right: 4, bottom: 2 },
  };
  const changes = editCollisionCells(data, { left: 1, top: 0, right: 3, bottom: 1 }, true, false);

  assert.deepEqual(data.rows, ["###...", "##...."]);
  const exported = exportedCollision(data);
  assert.equal(exported.grid.columns, 3);
  assert.equal(exported.rows[0], "#..");
  assert.equal(exported.detail.rows[0], "#.");
  assert.equal(exported.detail.rows[1], "..");
  undoCollisionCells(changes);
  assert.deepEqual(data.rows, ["......", "......"]);
  assert.deepEqual(source.rows, ["..."]);
  assert.deepEqual(source.detail.rows, ["..", ".."]);
});
