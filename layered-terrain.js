"use strict";

const LayeredTerrain = (() => {
  const terrainMath = typeof module === "undefined" ? Terrain : require("./terrain.js");
  const collisionMath = typeof module === "undefined" ? Collision : require("./collision.js");

  function create(terrain, collision, width, height, { vehicleWidth = 0, vehicleHeight = 0, waterSpeedKmh = 0, cacheFloors = false } = {}) {
    const { columns, rows } = collision.grid;
    const size = columns * rows;
    const dx = width / columns;
    const dy = height / rows;
    const heights = collisionMath.elevations(collision);
    const waterGrid = collisionMath.waterGrid(terrain, collision, true);
    const layers = collision.surfaceLayers;
    const descriptor = layers.surfaces;
    const cells = layers.cells;
    const requiredHeight = vehicleHeight > 0 ? Math.ceil(vehicleHeight * 100) : 245;
    const footprint = collisionMath.clearance(collision, width, height, vehicleWidth);
    const recentFloors = cacheFloors ? new Map() : null;
    const columnAt = (x) => Math.min(columns - 1, Math.floor(x * columns));
    const rowAt = (y) => Math.min(rows - 1, Math.floor(y * rows));
    const columnOf = (id) => (id % size) % columns;
    const rowOf = (id) => Math.floor((id % size) / columns);
    const cellAt = (point) => rowAt(point.y) * columns + columnAt(point.x);

    function info(id) {
      if (!recentFloors) return readFloor(id);
      const cached = recentFloors.get(id);
      if (cached !== undefined) return cached;
      const floor = readFloor(id);
      if (recentFloors.size === 4096) recentFloors.clear();
      recentFloors.set(id, floor);
      return floor;
    }

    function readFloor(id) {
      const cell = id % size;
      const level = Math.floor(id / size);
      const entries = cells[cell];
      if (entries) {
        const entry = entries[level];
        if (!entry) return null;
        const [elevation, right, down, index, clearance, depth] = entry;
        const water = depth >= 150;
        return { elevation, right, down, surface: descriptor[index], clearance, depth, water,
          blocked: clearance === 0 || (clearance !== null &&
            clearance < requiredHeight + (water && waterSpeedKmh > 0 ? depth : 0)) };
      }
      if (level) return null;
      const x = columnOf(id);
      const y = rowOf(id);
      const status = collision.rows[y][x];
      const water = waterGrid?.rows[y]?.[x] === "#";
      const elevation = heights?.[cell];
      const sample = terrainMath.cellAt(terrain, Math.floor((x + 0.5) * terrain.grid.columns / columns),
        Math.floor((y + 0.5) * terrain.grid.rows / rows));
      const surface = terrain.surfaces[sample?.[3]];
      const depth = terrainMath.wadingDepthInCell(collision.wadingWater, x, y);
      return { elevation: elevation === -32768 ? null : elevation ?? sample?.[0] ?? null,
        right: sample?.[1] ?? 0, down: sample?.[2] ?? 0, surface,
        depth: depth === 0 && surface?.type === "Water" ? null : depth,
        water, blocked: status === "#", unknown: status === "?" && !water };
    }

    function ids(cell) {
      const count = cells[cell]?.length ?? 1;
      return Array.from({ length: count }, (_, level) => cell + level * size);
    }

    function at(point) {
      if (!(point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1)) return null;
      const cell = cellAt(point);
      const entries = cells[cell];
      if (point.layer !== undefined) {
        return Number.isInteger(point.layer) && point.layer >= 0 && point.layer < (entries?.length ?? 1) ?
          cell + point.layer * size : null;
      }
      if (!entries || entries.length === 1) return cell;
      const elevation = heights?.[cell];
      return elevation === undefined || elevation === -32768 ? cell :
        ids(cell).reduce((best, id) => Math.abs(info(id).elevation - elevation) < Math.abs(info(best).elevation - elevation) ? id : best);
    }

    function center(id) {
      return { x: (columnOf(id) + 0.5) / columns, y: (rowOf(id) + 0.5) / rows, layer: Math.floor(id / size) };
    }

    function status(id) {
      const value = id === null ? null : info(id);
      if (!value || value.unknown) return "unknown";
      if (value.blocked) return "blocked";
      if (value.water && !(waterSpeedKmh > 0)) return "water";
      return "clear";
    }

    function elevation(value) {
      return value.elevation === null ? null : value.elevation + (value.water && waterSpeedKmh > 0 ? (value.depth ?? 0) / 10 : 0);
    }

    function bestNeighbor(from, cell) {
      const a = info(from);
      const x = (columnOf(cell) - columnOf(from)) * dx;
      const y = (rowOf(cell) - rowOf(from)) * dy;
      const maximum = terrainMath.maxGrade * Math.hypot(x, y) * 10 + 1;
      let best = null;
      let closest = Infinity;
      let bestIsWater = false;
      for (const candidate of ids(cell)) {
        const b = info(candidate);
        const first = elevation(a);
        const second = elevation(b);
        if (waterSpeedKmh > 0 && a.water && b.water) {
          const score = first === null || second === null ? 0 : Math.abs(second - first);
          if (!bestIsWater || score < closest) {
            best = candidate;
            closest = score;
            bestIsWater = true;
          }
          continue;
        }
        if (bestIsWater) continue;
        if (first === null || second === null) {
          if ((a.water || b.water) && waterSpeedKmh > 0 && !cells[cell] && !cells[from % size]) return candidate;
          continue;
        }
        const difference = second - first;
        if (Math.abs(difference) > maximum) continue;
        const slope = (a.right * x + a.down * y) / 100;
        const score = Math.abs(difference - slope);
        if (score < closest) {
          best = candidate;
          closest = score;
        }
      }
      return best;
    }

    function neighbor(from, column, row) {
      if (column < 0 || column >= columns || row < 0 || row >= rows) return null;
      const cell = row * columns + column;
      const next = bestNeighbor(from, cell);
      if (next !== null && (cells[from % size]?.length ?? 1) === 1 && (cells[cell]?.length ?? 1) === 1) return next;
      // Both directions must agree about the continuation. A crossing never creates a vertical link.
      return next !== null && bestNeighbor(next, from % size) === from ? next : null;
    }

    function step(from, column, row) {
      const next = neighbor(from, column, row);
      if (next === null || row === rowOf(from) || column === columnOf(from)) return next;
      const horizontal = neighbor(from, column, rowOf(from));
      const vertical = neighbor(from, columnOf(from), row);
      const corners = [horizontal, vertical];
      if (corners.some((id) => status(id) !== "clear" || neighbor(id, column, row) !== next)) return null;
      return next;
    }

    function widthBlocked(start, end, from, to) {
      if (!footprint) return false;
      const first = info(from);
      const second = info(to);
      const a = center(from);
      const b = center(to);
      const z0 = elevation(first);
      const z1 = elevation(second);
      const spanX = (b.x - a.x) * width;
      const spanY = (b.y - a.y) * height;
      const span = spanX * spanX + spanY * spanY;
      return footprint.blocksLayeredSegment(start, end, (column, row) => {
        const cell = row * columns + column;
        if (!cells[cell] && !cells[from % size] && !cells[to % size]) return collision.rows[row][column] === "#";
        if (z0 === null || z1 === null) return collision.rows[row][column] === "#";
        const x = (column - columnOf(from)) * dx;
        const y = (row - rowOf(from)) * dy;
        const t = span ? Math.max(0, Math.min(1, (x * spanX + y * spanY) / span)) : 0;
        const sideX = x - t * spanX;
        const sideY = y - t * spanY;
        const expected = z0 + t * (z1 - z0) + (first.right * sideX + first.down * sideY) / 100;
        const tolerance = 1 + terrainMath.maxGrade * Math.hypot(sideX, sideY) * 10;
        let nearest = null;
        let closest = tolerance;
        const floating = waterSpeedKmh > 0 && first.water && second.water;
        let nearestIsWater = false;
        for (const id of ids(cell)) {
          const surface = info(id);
          const z = elevation(surface);
          if (floating && surface.water) {
            const distance = z === null ? 0 : Math.abs(z - expected);
            if (!nearestIsWater || distance < closest) {
              nearest = surface;
              closest = distance;
              nearestIsWater = true;
            }
          } else if (!nearestIsWater && z !== null && Math.abs(z - expected) <= closest) {
            nearest = surface;
            closest = Math.abs(z - expected);
          }
        }
        // A footprint that extends past the side of a deck has no support on that level.
        return !nearest || nearest.unknown || nearest.blocked;
      });
    }

    function segment(start, end, visit = null) {
      let id = at(start);
      const goal = at(end);
      if (id === null || goal === null) return "unknown";
      const deltaX = (end.x - start.x) * columns;
      const deltaY = (end.y - start.y) * rows;
      const stepX = Math.sign(deltaX);
      const stepY = Math.sign(deltaY);
      let tx = stepX ? (columnOf(id) + (stepX > 0 ? 1 : 0) - start.x * columns) / deltaX : Infinity;
      let ty = stepY ? (rowOf(id) + (stepY > 0 ? 1 : 0) - start.y * rows) / deltaY : Infinity;
      let t = 0;
      const point = (f) => ({ x: start.x + (end.x - start.x) * f, y: start.y + (end.y - start.y) * f });
      while (true) {
        const state = status(id);
        if (state !== "clear") return state;
        const last = id % size === goal % size;
        const crossingX = columnOf(id) === columnOf(goal) ? Infinity : tx;
        const crossingY = rowOf(id) === rowOf(goal) ? Infinity : ty;
        const nextT = last ? 1 : Math.min(crossingX, crossingY);
        if (last && id !== goal) return "blocked";
        if (widthBlocked(point(t), point(nextT), id, id)) return "blocked";
        if (visit && nextT > t) visit(info(id), nextT - t);
        if (last) return "clear";
        const moveX = crossingX <= crossingY + 1e-10;
        const moveY = crossingY <= crossingX + 1e-10;
        const next = step(id, columnOf(id) + (moveX ? stepX : 0), rowOf(id) + (moveY ? stepY : 0));
        if (next === null) return "blocked";
        if (moveX) tx += 1 / Math.abs(deltaX);
        if (moveY) ty += 1 / Math.abs(deltaY);
        id = next;
        t = nextT;
      }
    }

    function path(points) {
      for (let i = 1; i < points.length; i++) {
        const result = segment(points[i - 1], points[i]);
        if (result !== "clear") return result;
      }
      return "clear";
    }

    function sample(points) {
      const pieces = [];
      let sampledMeters = 0;
      let classifiedMeters = 0;
      let waterMeters = 0;
      for (let i = 1; i < points.length; i++) {
        const x = (points[i].x - points[i - 1].x) * width;
        const y = (points[i].y - points[i - 1].y) * height;
        const length = Math.hypot(x, y);
        if (!length) continue;
        let measured = 0;
        const result = segment(points[i - 1], points[i], (floor, fraction) => {
          const horizontal = fraction * length;
          measured += horizontal;
          const grade = floor.water ? 0 : Math.max(-terrainMath.maxGrade, Math.min(terrainMath.maxGrade,
            (floor.right * x + floor.down * y) / (1000 * length)));
          sampledMeters += horizontal;
          if (floor.water || (floor.surface && !["Unknown", "Default"].includes(floor.surface.type))) classifiedMeters += horizontal;
          if (floor.water) waterMeters += horizontal;
          pieces.push({ legIndex: i - 1, distance: horizontal * Math.hypot(1, grade), grade,
            surface: floor.surface, water: floor.water, wadingDepthCm: floor.depth });
        });
        if (result === "unknown" && measured < length) {
          pieces.push({ legIndex: i - 1, distance: length - measured, grade: 0, surface: null });
        }
      }
      return { pieces, sampledMeters, classifiedMeters, waterMeters };
    }

    function levels(point) {
      const cell = cellAt(point);
      return cells[cell] ? ids(cell).map((id) => info(id)) : [];
    }

    return { at, center, columnOf, rowOf, elevation, info, levels, path, sample, segment, status, step, widthBlocked };
  }

  return { create };
})();

if (typeof module !== "undefined") module.exports = LayeredTerrain;
