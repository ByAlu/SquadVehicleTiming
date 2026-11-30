"use strict";

const AutoPath = (() => {
  const terrainMath = typeof module === "undefined" ? Terrain : require("./terrain.js");
  const collisionMath = typeof module === "undefined" ? Collision : require("./collision.js");
  const layeredTerrain = typeof module === "undefined" ? LayeredTerrain : require("./layered-terrain.js");
  const directions = [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [1, -1], [-1, 1], [1, 1]];

  class MinQueue {
    entries = [];

    push(entry) {
      const entries = this.entries;
      let index = entries.length;
      entries.push(entry);
      while (index > 0) {
        const parent = (index - 1) >> 1;
        if (entries[parent].cost <= entry.cost) break;
        entries[index] = entries[parent];
        index = parent;
      }
      entries[index] = entry;
    }

    pop() {
      const entries = this.entries;
      const first = entries[0];
      const last = entries.pop();
      if (!entries.length) return first;
      let index = 0;
      while (index * 2 + 1 < entries.length) {
        let child = index * 2 + 1;
        if (child + 1 < entries.length && entries[child + 1].cost < entries[child].cost) child++;
        if (last.cost <= entries[child].cost) break;
        entries[index] = entries[child];
        index = child;
      }
      entries[index] = last;
      return first;
    }
  }

  function* findLayered(start, end, terrain, width, height, options) {
    const { collision, tracked, speedKmh, waterSpeedKmh, profile } = options;
    const graph = layeredTerrain.create(terrain, collision, width, height, { ...options, cacheFloors: true });
    const from = graph.at(start);
    const to = graph.at(end);
    if (graph.status(from) !== "clear" || graph.status(to) !== "clear") return null;
    const direct = graph.segment(start, end) === "clear";
    const fallback = direct ? { via: [], direct: true } : null;
    if (from === to || graph.segment(start, graph.center(from)) !== "clear" ||
        graph.segment(graph.center(to), end) !== "clear") return fallback;
    const { columns, rows } = collision.grid;
    const dxMeters = width / columns;
    const dyMeters = height / rows;
    // An estimated cruising speed keeps each frontier moving toward the opposite end.
    const referenceSpeed = Math.max(waterSpeedKmh || 0, speedKmh * 0.75) / 3.6;
    const steps = directions.map(([x, y]) => ({ x, y, distance: Math.hypot(x * dxMeters, y * dyMeters) }));
    const searches = [[from, to], [to, from]].map(([startId, goalId]) => {
      const goalX = graph.columnOf(goalId);
      const goalY = graph.rowOf(goalId);
      const estimate = (x, y) => Math.hypot((x - goalX) * dxMeters, (y - goalY) * dyMeters) / referenceSpeed;
      const queue = new MinQueue();
      queue.push({ id: startId, time: 0, cost: estimate(graph.columnOf(startId), graph.rowOf(startId)) });
      return { queue, estimate, reached: new Map([[startId, { time: 0, previous: null }]]) };
    });

    function speedAt(floor, grade) {
      if (floor.water) return waterSpeedKmh / 3.6;
      const pace = terrainMath.paceForSurface(floor.surface, tracked);
      return Math.min(speedKmh * terrainMath.paceForGrade(grade, pace),
        terrainMath.wadingSpeedLimitKmh(floor.depth, profile)) / 3.6;
    }

    // Expand both ends so a disconnected endpoint can finish the search from its smaller component.
    let examined = 0;
    while (searches.every(({ queue }) => queue.entries.length)) {
      if (++examined % 128 === 0) yield;
      const backward = examined % 2 === 0;
      const { queue, estimate, reached } = searches[Number(backward)];
      const { id, time } = queue.pop();
      const current = reached.get(id);
      if (current.settled || time !== current.time) continue;
      current.settled = true;
      if (searches[Number(!backward)].reached.has(id)) {
        const [forward, reverse] = searches;
        const forwardIds = new Set();
        for (let cell = id; cell !== null; cell = forward.reached.get(cell).previous) forwardIds.add(cell);
        let meeting = id;
        for (let cell = reverse.reached.get(id).previous; cell !== null; cell = reverse.reached.get(cell).previous) {
          if (forwardIds.has(cell)) meeting = cell;
        }
        const chain = [];
        for (let cell = meeting; cell !== null; cell = forward.reached.get(cell).previous) chain.push(graph.center(cell));
        chain.reverse();
        for (let cell = reverse.reached.get(meeting).previous; cell !== null; cell = reverse.reached.get(cell).previous) {
          chain.push(graph.center(cell));
        }
        const via = chain.filter((point, index) => {
          if (index === 0 || index === chain.length - 1) return true;
          const a = chain[index - 1];
          const b = chain[index + 1];
          return a.layer !== point.layer || b.layer !== point.layer ||
            Math.abs(2 * point.x - a.x - b.x) > 1e-10 || Math.abs(2 * point.y - a.y - b.y) > 1e-10;
        }).filter((point) => ![start, end].some((endpoint) => point.x === endpoint.x && point.y === endpoint.y));
        if (graph.path([start, ...via, end]) === "clear") return { via, direct };
        const detailed = chain.filter((point) => ![start, end].some((endpoint) =>
          point.x === endpoint.x && point.y === endpoint.y));
        if (graph.path([start, ...detailed, end]) === "clear") return { via: detailed, direct };
      }
      const x = graph.columnOf(id);
      const y = graph.rowOf(id);
      const floor = graph.info(id);
      const z = graph.elevation(floor);
      for (const { x: sx, y: sy, distance } of steps) {
        const next = graph.step(id, x + sx, y + sy);
        const known = reached.get(next);
        if (known?.settled || graph.status(next) !== "clear") continue;
        const edgeStart = backward ? next : id;
        const edgeEnd = backward ? id : next;
        if (graph.widthBlocked(graph.center(edgeStart), graph.center(edgeEnd), edgeStart, edgeEnd)) continue;
        const target = graph.info(next);
        const targetZ = graph.elevation(target);
        const grade = (floor.water && target.water) || z === null || targetZ === null ? 0 : Math.min(terrainMath.maxGrade,
          Math.max(-terrainMath.maxGrade, (backward ? z - targetZ : targetZ - z) / (10 * distance)));
        const spent = time + distance * Math.hypot(1, grade) * (1 / speedAt(floor, grade) + 1 / speedAt(target, grade)) / 2;
        if (known && known.time <= spent) continue;
        reached.set(next, { time: spent, previous: id });
        queue.push({ id: next, time: spent, cost: spent + estimate(x + sx, y + sy) });
      }
    }
    return fallback;
  }

  function* search(start, end, terrain, width, height, options) {
    const { tracked, speedKmh, waterSpeedKmh, collision, profile, vehicleWidth } = options;
    if (!(width > 0 && height > 0 && speedKmh > 0) || !terrain) return null;
    if (collision?.surfaceLayers) return yield* findLayered(start, end, terrain, width, height, options);
    const searchGrid = collision?.grid ?? terrain.grid;
    const { columns, rows } = searchGrid;
    const waterSpeed = waterSpeedKmh > 0 ? waterSpeedKmh / 3.6 : 0;
    const water = collisionMath.waterGrid(terrain, collision, waterSpeed > 0);
    const waterSupport = waterSpeed ? water : null;
    const footprint = collisionMath.clearance(collision, width, height, vehicleWidth);
    const sameWaterGrid = water?.grid === searchGrid;
    const terrainColumns = Int32Array.from({ length: columns }, (_, x) => Math.floor((x + 0.5) * terrain.grid.columns / columns));
    const terrainRows = Int32Array.from({ length: rows }, (_, y) => Math.floor((y + 0.5) * terrain.grid.rows / rows));
    const heights = collisionMath.elevations(collision);
    const baseGround = collision?.baseGround;
    const detailBounds = collision?.detailBounds;
    const dxMeters = width / columns;
    const dyMeters = height / rows;
    const speed = speedKmh / 3.6;
    const fastestSpeed = Math.max(waterSpeed, speed * terrainMath.paceForGrade(-terrainMath.maxGrade, 1));
    const diagonal = Math.hypot(dxMeters, dyMeters);
    const steps = directions.map(([dx, dy]) => ({ dx, dy, distance: Math.hypot(dx * dxMeters, dy * dyMeters) }));
    const cellPace = terrain.surfaces.map((surface) => terrainMath.paceForSurface(surface, tracked));
    const columnAt = (x) => Math.min(columns - 1, Math.floor(x * columns));
    const rowAt = (y) => Math.min(rows - 1, Math.floor(y * rows));
    const startX = columnAt(start.x);
    const startY = rowAt(start.y);
    const endX = columnAt(end.x);
    const endY = rowAt(end.y);
    const startId = startY * columns + startX;
    const endId = endY * columns + endX;
    const center = (x, y) => ({ x: (x + 0.5) / columns, y: (y + 0.5) / rows });
    const unsafe = (a, b) => (!waterSpeed && water && collisionMath.segment(a, b, water) === "blocked") ||
      (collision && collisionMath.segment(a, b, collision, waterSupport, footprint) !== "clear");
    const terrainAt = (x, y) => terrainMath.cellAt(terrain, terrainColumns[x], terrainRows[y]);
    const waterAt = (x, y) => sameWaterGrid && water.rows[y]?.[x] === "#";

    function speedAt(x, y, surfaceIndex, pace) {
      if (waterSpeed && waterAt(x, y)) return waterSpeed;
      const landSpeed = speed * pace * (cellPace[surfaceIndex] ?? 1);
      const sample = terrainMath.wadingDepthInCell(collision?.wadingWater, x, y);
      const depth = sample === 0 && terrain.surfaces[surfaceIndex]?.type === "Water" ? null : sample;
      return depth === 0 ? landSpeed : Math.min(landSpeed, terrainMath.wadingSpeedLimitKmh(depth, profile) / 3.6);
    }

    function passable(x, y) {
      if (waterAt(x, y)) return waterSpeed > 0 && (!collision || collision.rows[y]?.[x] !== "#");
      return collision ? collision.rows[y]?.[x] === "." : Boolean(terrainAt(x, y));
    }

    function gradeBetween(x, y, nx, ny, distance) {
      const fromWater = waterSpeed > 0 && waterAt(x, y);
      const toWater = waterSpeed > 0 && waterAt(nx, ny);
      if (fromWater && toWater) return 0;
      if (baseGround && !collisionMath.inDetail(x, y, detailBounds) && !collisionMath.inDetail(nx, ny, detailBounds)) {
        const base = baseGround.grid;
        const fromColumn = Math.floor(x * base.columns / columns);
        const fromRow = Math.floor(y * base.rows / rows);
        const toColumn = Math.floor(nx * base.columns / columns);
        const toRow = Math.floor(ny * base.rows / rows);
        const from = baseGround.heights[fromRow * base.columns + fromColumn];
        const to = baseGround.heights[toRow * base.columns + toColumn];
        if (from !== -32768 && to !== -32768) {
          const baseDistance = Math.hypot((toColumn - fromColumn) * width / base.columns,
            (toRow - fromRow) * height / base.rows);
          return baseDistance ? (to - from) / (10 * baseDistance) : 0;
        }
      }
      if (heights) {
        const from = heights[y * columns + x];
        const to = heights[ny * columns + nx];
        if (from !== -32768 && to !== -32768) return (to - from) / (10 * distance);
      }
      const from = terrainAt(x, y);
      const to = terrainAt(nx, ny);
      // Where water has no sampled support, use the slope of the adjacent bank.
      if (fromWater || toWater) {
        const bank = fromWater ? to : from;
        return ((bank?.[1] ?? 0) * (nx - x) * dxMeters + (bank?.[2] ?? 0) * (ny - y) * dyMeters) /
          (1000 * distance);
      }
      if (!from || !to) return 0;
      const coarseDx = (terrainColumns[nx] - terrainColumns[x]) * width / terrain.grid.columns;
      const coarseDy = (terrainRows[ny] - terrainRows[y]) * height / terrain.grid.rows;
      if (coarseDx === 0 && coarseDy === 0) {
        return ((from[1] ?? 0) * (nx - x) * dxMeters + (from[2] ?? 0) * (ny - y) * dyMeters) / (1000 * distance);
      }
      return (to[0] - from[0]) / (10 * Math.hypot(coarseDx, coarseDy));
    }

    function lowerBound(x, y) {
      const dx = Math.abs(endX - x);
      const dy = Math.abs(endY - y);
      const both = Math.min(dx, dy);
      return (both * diagonal + (dx - both) * dxMeters + (dy - both) * dyMeters) / fastestSpeed;
    }

    function canStep(x, y, nx, ny, distance) {
      if (!passable(nx, ny) || (x !== nx && y !== ny && (!passable(nx, y) || !passable(x, ny)))) return false;
      if (!waterSpeed && water && !sameWaterGrid &&
          collisionMath.segment(center(x, y), center(nx, ny), water) === "blocked") return false;
      return Math.abs(gradeBetween(x, y, nx, ny, distance)) <= terrainMath.maxGrade;
    }

    function directPassable() {
      const deltaX = (end.x - start.x) * columns;
      const deltaY = (end.y - start.y) * rows;
      const stepX = Math.sign(deltaX);
      const stepY = Math.sign(deltaY);
      let x = startX;
      let y = startY;
      let crossingX = stepX ? (x + (stepX > 0 ? 1 : 0) - start.x * columns) / deltaX : Infinity;
      let crossingY = stepY ? (y + (stepY > 0 ? 1 : 0) - start.y * rows) / deltaY : Infinity;
      while (x !== endX || y !== endY) {
        const tx = x === endX ? Infinity : crossingX;
        const ty = y === endY ? Infinity : crossingY;
        const dx = tx <= ty + 1e-10 ? stepX : 0;
        const dy = ty <= tx + 1e-10 ? stepY : 0;
        if (!canStep(x, y, x + dx, y + dy, Math.hypot(dx * dxMeters, dy * dyMeters))) return false;
        x += dx;
        y += dy;
        if (dx) crossingX += 1 / Math.abs(deltaX);
        if (dy) crossingY += 1 / Math.abs(deltaY);
      }
      return true;
    }

    if (!passable(startX, startY) || !passable(endX, endY) ||
        (!waterSpeed && water && (collisionMath.segment(start, start, water) === "blocked" ||
          collisionMath.segment(end, end, water) === "blocked"))) return null;
    const direct = !unsafe(start, end) && directPassable();
    const directResult = direct ? { via: [], direct: true } : null;
    if (startId === endId || unsafe(start, center(startX, startY)) || unsafe(center(endX, endY), end)) return directResult;
    // A cost of zero marks an unreached cell. The start is visited before any neighbor is relaxed.
    const costs = new Float64Array(rows * columns);
    const previous = new Int32Array(costs.length);
    const visited = new Uint8Array(costs.length);
    const queue = new MinQueue();
    queue.push({ id: startId, cost: lowerBound(startX, startY) });

    let examined = 0;
    while (queue.entries.length) {
      if (++examined % 128 === 0) yield;
      const { id } = queue.pop();
      if (visited[id]) continue;
      if (id === endId) {
        const via = pathPoints(previous, startId, endId, columns, rows, start, end);
        const points = [start, ...via, end];
        if ((!waterSpeed && water && collisionMath.path(points, water) === "blocked") ||
            (collision && collisionMath.path(points, collision, waterSupport, footprint) !== "clear")) return directResult;
        return { via, direct };
      }
      visited[id] = 1;
      const x = id % columns;
      const y = Math.floor(id / columns);
      const cell = terrainAt(x, y);
      for (const { dx, dy, distance } of steps) {
        const nx = x + dx;
        const ny = y + dy;
        if (!canStep(x, y, nx, ny, distance) || footprint?.blocksStep(x, y, dx, dy)) continue;
        const nextId = ny * columns + nx;
        if (visited[nextId]) continue;
        const next = terrainAt(nx, ny);
        const grade = gradeBetween(x, y, nx, ny, distance);
        const pace = terrainMath.paceForGrade(grade, 1);
        const fromSpeed = speedAt(x, y, cell?.[3], pace);
        const toSpeed = speedAt(nx, ny, next?.[3], pace);
        const cost = costs[id] + distance * Math.hypot(1, grade) * (1 / fromSpeed + 1 / toSpeed) / 2;
        if (costs[nextId] && cost >= costs[nextId]) continue;
        costs[nextId] = cost;
        previous[nextId] = id;
        queue.push({ id: nextId, cost: cost + lowerBound(nx, ny) });
      }
    }
    return directResult;
  }

  function pathPoints(previous, startId, endId, columns, rows, start, end) {
    const cells = [];
    for (let id = endId; id !== startId; id = previous[id]) cells.push(id);
    cells.push(startId);
    cells.reverse();
    // Combine consecutive steps in the same direction without cutting corners.
    return cells.filter((id, index) => index === 0 || index === cells.length - 1 ||
      id - cells[index - 1] !== cells[index + 1] - id ||
      2 * (id % columns) !== cells[index - 1] % columns + cells[index + 1] % columns)
      .map((id) => ({ x: (id % columns + 0.5) / columns, y: (Math.floor(id / columns) + 0.5) / rows }))
      .filter((point) => (point.x !== start.x || point.y !== start.y) && (point.x !== end.x || point.y !== end.y));
  }

  function find(start, end, terrain, width, height, options) {
    const iterator = search(start, end, terrain, width, height, options);
    let result = iterator.next();
    while (!result.done) result = iterator.next();
    return result.value;
  }

  async function findAsync(start, end, terrain, width, height, options) {
    const iterator = search(start, end, terrain, width, height, options);
    while (!options.signal?.aborted) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (options.signal?.aborted) break;
      const deadline = performance.now() + 12;
      for (let batch = 0; batch < 16; batch++) {
        const result = iterator.next();
        if (result.done) return result.value;
        if (performance.now() >= deadline) break;
      }
    }
    iterator.return();
    return null;
  }

  return { find, findAsync };
})();

if (typeof module !== "undefined") module.exports = AutoPath;
