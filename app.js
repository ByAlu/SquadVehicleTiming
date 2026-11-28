"use strict";

const find = (id) => document.getElementById(id);
const sdk = window.squadSdkData;
const vehicles = window.squadVehicles;
const mapSelect = find("map-select");
const factionSelect = find("faction-select");
const vehicleSelect = find("vehicle-select");
const addVehicleButton = find("add-vehicle");
const autoPathButton = find("auto-path");
const removeAutoPathButton = find("remove-auto-path");
const autoPathStatus = find("auto-path-status");
const nodeSurfaceSelect = find("node-surface");
const nodeSurfaceField = find("node-surface-field");
const mapSurfaceSelect = find("map-surface");
const mapSurfaceField = find("map-surface-field");
const showLegTimes = find("show-leg-times");
const viewport = find("viewport");
const stage = find("stage");
const image = find("map-image");
const overlay = find("overlay");
const terrainOverlay = find("terrain-overlay");
const terrainOverlayToggle = find("terrain-overlay-toggle");
const speedOverlayToggle = find("speed-overlay-toggle");
const terrainKey = find("terrain-key");
const terrainLegend = find("terrain-legend");
const terrainOverlayStatus = find("terrain-overlay-status");
const heightOverlay = find("height-overlay");
const heightOverlayToggle = find("height-overlay-toggle");
const heightKey = find("height-key");
const heightLegend = find("height-legend");
const heightOverlayStatus = find("height-overlay-status");
const collisionOverlay = find("collision-overlay");
const collisionOverlayToggle = find("collision-overlay-toggle");
const collisionKey = find("collision-key");
const collisionLegend = find("collision-legend");
const collisionOverlayStatus = find("collision-overlay-status");
const mapCursorLabel = find("map-cursor-label");
const cursor = find("cursor");
const mapMessage = find("map-message");
const svgNamespace = "http://www.w3.org/2000/svg";
const numeric = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const defaultWaterSpeedKmh = 10;
const vehicleColors = ["#e1fa91", "#85d9ff", "#ffc180", "#f0a7ef", "#91edc6", "#ffaaa8", "#bbc1ff", "#ffdf75"];

const route = [];
const edits = [];
const speeds = new Map();
const configurations = new Map();
const drivingModels = new WeakMap();
const vehiclesByFaction = new Map();
const selectedVehicles = new Map();
const comparisons = new Map();
const routeEstimates = new Map();
const terrainEdges = new Map();
const collisionEdges = new Map();
const keyboardPoint = { x: 0.5, y: 0.5 };
let keyboardActive = false;
let mode = "draw";
let gesture = null;
let loadId = 0;
let zoom = 1;
let left = 0;
let mapTop = 0;
let drawnWidth = 0;
let drawnHeight = 0;
let mapWidth = 0;
let mapHeight = 0;
let terrainGrid = null;
let paintedTerrain = null;
let paintedWater = null;
let paintedHeight = null;
let terrainPointer = null;
let terrainStatus = "unavailable";
let collisionGrid = null;
let collisionStatus = "unavailable";
let paintedCollision = null;
let paintedCollisionWater = null;
let selectedNode = null;
let routeSearch = null;

function selectMap() {
  finishGesture();
  const map = sdk.maps[mapSelect.selectedIndex];
  const request = ++loadId;
  mapWidth = map.widthMeters ?? 0;
  mapHeight = map.heightMeters ?? 0;
  terrainGrid = null;
  paintedTerrain = null;
  paintedWater = null;
  paintedHeight = null;
  collisionGrid = null;
  mapSurfaceSelect.value = "upper";
  mapSurfaceField.hidden = true;
  paintedCollision = null;
  paintedCollisionWater = null;
  terrainStatus = map.sourceLayer ? "loading" : "unavailable";
  collisionStatus = map.sourceLayer ? "loading" : "unavailable";
  drawnWidth = 0;
  drawnHeight = 0;
  updateMapOverlays();
  clearRoute();
  find("map-heading").textContent = map.name;
  viewport.setAttribute("aria-label", `${map.name} route map`);
  find("map-detail").textContent = mapWidth >= 1 && mapHeight >= 1
    ? `${numeric.format(mapWidth)} × ${numeric.format(mapHeight)} m · ${map.scaleLabel}`
    : "SDK dimensions unavailable for this map.";
  updateEstimate();
  stage.classList.remove("ready");
  updateButtons();
  mapMessage.hidden = false;
  mapMessage.textContent = "Loading minimap…";
  const src = `maps/${encodeURIComponent(map.name)}/minimap.webp`;
  const incoming = new Image();
  incoming.onload = () => {
    if (request !== loadId) return;
    image.src = src;
    image.width = incoming.naturalWidth;
    image.height = incoming.naturalHeight;
    mapMessage.hidden = true;
    stage.classList.add("ready");
    fitMap();
  };
  incoming.onerror = () => {
    if (request === loadId) mapMessage.textContent = "The minimap image could not be loaded.";
  };
  incoming.src = src;
  if (map.sourceLayer) {
    Collision.load(map, window.squadWaterData?.[map.name], window.squadWadingWaterData?.[map.name]).then((grid) => {
      if (request !== loadId) return;
      collisionGrid = grid;
      mapSurfaceField.hidden = !grid.surfaceLayers;
      paintedTerrain = null;
      paintedHeight = null;
      collisionStatus = "ready";
      updateMapOverlays();
      collisionEdges.clear();
      terrainEdges.clear();
      routeEstimates.clear();
      updateEstimate();
      updateButtons();
    }).catch(() => {
      if (request !== loadId) return;
      collisionStatus = "unavailable";
      updateMapOverlays();
      updateEstimate();
      updateButtons();
    });
    Terrain.load(map).then((grid) => {
      if (request !== loadId) return;
      terrainGrid = grid;
      terrainStatus = "ready";
      updateMapOverlays();
      collisionEdges.clear();
      terrainEdges.clear();
      routeEstimates.clear();
      updateEstimate();
      updateButtons();
    }).catch(() => {
      if (request !== loadId) return;
      terrainStatus = "unavailable";
      updateMapOverlays();
      updateEstimate();
      updateButtons();
    });
  }
}

function surfaceName(type) {
  return type.replace(/([a-z])([A-Z])/g, "$1 $2");
}

function renderOverlayLegend(legend, entries) {
  legend.replaceChildren(...entries.map(([label, color]) => {
    const item = document.createElement("li");
    const swatch = document.createElement("span");
    swatch.className = "terrain-swatch";
    swatch.setAttribute("aria-hidden", "true");
    swatch.style.backgroundColor = color;
    item.append(swatch, label);
    return item;
  }));
}

function updateMapOverlays() {
  updateTerrainOverlay();
  updateHeightOverlay();
  updateCollisionOverlay();
  updateMapCursorLabel();
}

function updateTerrainOverlay() {
  const active = terrainOverlayToggle.getAttribute("aria-pressed") === "true";
  const water = collisionGrid?.water ?? null;
  terrainKey.hidden = !active;
  terrainOverlay.hidden = !active || !terrainGrid;
  if (active && !terrainGrid) {
    terrainLegend.replaceChildren();
    terrainOverlayStatus.hidden = false;
    terrainOverlayStatus.textContent = terrainStatus === "loading"
      ? "Loading terrain data…" : "Terrain data unavailable for this map.";
  } else if (active && (paintedTerrain !== terrainGrid || paintedWater !== water)) {
    const surfaces = Terrain.drawSurfaceOverlay(terrainOverlay, terrainGrid, water, overlayLayers());
    renderOverlayLegend(terrainLegend, (surfaces ?? []).map(([type, color]) => [surfaceName(type), color]));
    terrainOverlayStatus.hidden = Boolean(surfaces?.length);
    if (!surfaces) {
      terrainOverlay.hidden = true;
      terrainOverlayStatus.textContent = "Terrain overlay unavailable in this browser.";
    } else {
      terrainOverlayStatus.textContent = surfaces.length ? "" : "No terrain samples for this map.";
      paintedTerrain = terrainGrid;
      paintedWater = water;
    }
  }
}

function updateHeightOverlay() {
  const active = heightOverlayToggle.getAttribute("aria-pressed") === "true";
  heightKey.hidden = !active;
  heightOverlay.hidden = true;
  heightLegend.hidden = true;
  heightOverlayStatus.hidden = true;
  if (!active) return;

  if (terrainGrid && paintedHeight !== terrainGrid) {
    const range = Terrain.drawHeightOverlay(heightOverlay, terrainGrid, overlayLayers());
    if (range) {
      find("height-ramp").style.background = range.gradient;
      find("height-min").textContent = `${numeric.format(range.min)} m`;
      find("height-max").textContent = range.min === range.max ? "" : `${numeric.format(range.max)} m`;
      paintedHeight = terrainGrid;
    }
  }
  if (!paintedHeight) {
    heightOverlayStatus.hidden = false;
    heightOverlayStatus.textContent = terrainStatus === "loading" ? "Loading elevation data…"
      : "Height overlay unavailable for this map.";
    return;
  }
  heightOverlay.hidden = false;
  heightLegend.hidden = false;
}

function updateCollisionOverlay() {
  const active = collisionOverlayToggle.getAttribute("aria-pressed") === "true";
  collisionKey.hidden = !active;
  collisionOverlay.hidden = true;
  if (!active) return;

  collisionLegend.hidden = true;
  collisionOverlayStatus.hidden = false;
  if (!collisionGrid) {
    collisionOverlayStatus.textContent = collisionStatus === "loading"
      ? "Loading collision data…" : "Collision data unavailable for this map.";
    return;
  }

  const water = Collision.waterGrid(terrainGrid, collisionGrid, true);
  if (paintedCollision !== collisionGrid || paintedCollisionWater !== water) {
    const legend = Collision.drawOverlay(collisionOverlay, collisionGrid, water, overlayLayers());
    if (!legend) {
      collisionOverlayStatus.textContent = "Collision overlay unavailable in this browser.";
      return;
    }
    renderOverlayLegend(collisionLegend, legend);
    paintedCollision = collisionGrid;
    paintedCollisionWater = water;
  }
  collisionOverlay.hidden = false;
  collisionLegend.hidden = false;
  collisionOverlayStatus.hidden = true;
}

function selectFaction() {
  const faction = factionSelect.value;
  const indices = vehiclesByFaction.get(faction);
  const names = new Map();
  for (const index of indices) {
    const { name } = vehicles[index];
    names.set(name, (names.get(name) ?? 0) + 1);
  }
  vehicleSelect.replaceChildren(...indices.map((index) => {
    const { name, type } = vehicles[index];
    const label = names.get(name) > 1 && type ? `${name} · ${type}` : name;
    return new Option(label, index);
  }));
  vehicleSelect.value = selectedVehicles.get(faction) ?? String(indices[0]);
  selectVehicle();
}

function selectVehicle() {
  selectedVehicles.set(factionSelect.value, vehicleSelect.value);
  const added = comparisons.has(Number(vehicleSelect.value));
  addVehicleButton.disabled = vehicleSelect.value === "" || added;
  addVehicleButton.textContent = added ? "Added" : "Add vehicle";
}

function nextVehicleColor() {
  const used = new Set([...comparisons.values()].map(({ color }) => color));
  let color;
  let index = 0;
  do {
    color = vehicleColors[index] ?? `hsl(${((index * 137.508) % 360).toFixed(2)} 85% 77%)`;
    index++;
  } while (used.has(color));
  return color;
}

function refreshVehicleEstimate(index) {
  cancelAutoRoute();
  for (const estimates of routeEstimates.values()) estimates.delete(index);
  updateEstimate();
  updateButtons();
  updateMapCursorLabel();
}

function canAutoRoute({ ground, model, speed }) {
  return ground && (model || speed >= 0.1);
}

function addVehicle() {
  const vehicleIndex = Number(vehicleSelect.value);
  const vehicle = vehicles[vehicleIndex];
  if (vehicleSelect.value === "" || !vehicle || comparisons.has(vehicleIndex)) return;
  const card = find("vehicle-comparison-template").content.firstElementChild.cloneNode(true);
  const color = nextVehicleColor();
  const ground = vehicle.type !== "Helicopter" && vehicle.type !== "Boat";
  const comparison = { vehicle, color, ground, card, model: null, speed: NaN, tracked: false, waterSpeedKmh: 0, wadingProfile: null };
  card.style.setProperty("--vehicle-color", color);
  card.querySelector(".vehicle-name").textContent = vehicle.name;
  const remove = card.querySelector(".remove-vehicle");
  remove.setAttribute("aria-label", `Remove ${vehicle.name}, ${vehicle.faction}`);
  remove.addEventListener("click", () => {
    comparisons.delete(vehicleIndex);
    card.remove();
    selectVehicle();
    vehicleSelect.focus();
    refreshVehicleEstimate(vehicleIndex);
  });

  const configurationField = card.querySelector(".configuration-field");
  const configurationSelect = configurationField.querySelector("select");
  for (const [index, profile] of (vehicle.drivingProfiles ?? []).entries()) {
    if (!drivingModels.has(profile)) drivingModels.set(profile, Driving.prepare(profile));
    if (drivingModels.get(profile)) configurationSelect.add(new Option(profile.name, index));
  }
  configurationField.hidden = configurationSelect.options.length < 2;
  configurationSelect.setAttribute("aria-label", `${vehicle.name} configuration`);
  configurationSelect.value = configurations.get(vehicle.id) ?? configurationSelect.options[0]?.value ?? "";
  const speedField = card.querySelector(".vehicle-speed");
  const speedInput = speedField.querySelector("input");
  const speedLabel = ground ? "Average speed on firm, flat ground" : "Average route speed";
  speedField.querySelector(".vehicle-speed-label").textContent = speedLabel;
  speedInput.setAttribute("aria-label", `${vehicle.name} ${speedLabel.toLowerCase()} in km/h`);
  speedInput.value = speeds.get(vehicle.id) ?? vehicle.assumedSpeedKmh ?? "";
  comparison.speed = speedInput.validity.valid ? speedInput.valueAsNumber : NaN;
  speedInput.addEventListener("input", () => {
    speeds.set(vehicle.id, speedInput.value);
    comparison.speed = speedInput.validity.valid ? speedInput.valueAsNumber : NaN;
    refreshVehicleEstimate(vehicleIndex);
  });
  const waterSpeedField = card.querySelector(".vehicle-water-speed");
  const applyConfiguration = () => {
    const profile = configurationSelect.value === "" ? null : vehicle.drivingProfiles[Number(configurationSelect.value)];
    comparison.model = profile ? drivingModels.get(profile) : null;
    comparison.wadingProfile = profile ?? vehicle.wadingProfile;
    comparison.vehicleWidth = ground ? profile?.widthMeters ?? vehicle.widthMeters ?? 0 : 0;
    comparison.vehicleHeight = ground ? profile?.heightMeters ?? vehicle.heightMeters ?? 0 : 0;
    comparison.tracked = profile?.tracked ?? (vehicle.type === "Tank" || /track/i.test(vehicle.type));
    const { amphibious, waterMotion } = profile ?? vehicle;
    const calculated = amphibious ? Driving.waterCruiseSpeedKmh(waterMotion) : null;
    const waterSpeed = calculated ? Math.max(0.1, Number(calculated.toFixed(1))) : defaultWaterSpeedKmh;
    comparison.waterSpeedKmh = amphibious ? waterSpeed : 0;
    waterSpeedField.hidden = !amphibious;
    waterSpeedField.textContent = amphibious
      ? `Water speed · ${numeric.format(waterSpeed)} km/h (${calculated ? "SDK estimate" : "fallback"})`
      : "";
    const detail = [vehicle.faction, vehicle.type];
    if (amphibious) detail.push("Amphibious");
    if (ground) detail.push(comparison.vehicleWidth ? `${numeric.format(comparison.vehicleWidth)} m wide` : "Width unavailable");
    if (ground && comparison.vehicleHeight) detail.push(`${numeric.format(comparison.vehicleHeight)} m tall`);
    card.querySelector(".vehicle-detail").textContent = detail.filter(Boolean).join(" · ");
    speedField.hidden = Boolean(comparison.model);
    refreshVehicleEstimate(vehicleIndex);
  };
  configurationSelect.addEventListener("change", () => {
    configurations.set(vehicle.id, configurationSelect.value);
    applyConfiguration();
  });
  comparisons.set(vehicleIndex, comparison);
  find("vehicle-comparisons").append(card);
  selectVehicle();
  applyConfiguration();
}

function formatDistance(meters) {
  return meters >= 1000 ? `${numeric.format(meters / 1000)} km` : `${numeric.format(meters)} m`;
}

function pathTo(node) {
  const path = [];
  for (let current = node; current; current = current.parent) path.push(current);
  return path.reverse();
}

function edgePoints(node, via = []) {
  return [node.parent, ...via, node];
}

function geometryFor(path, index) {
  return path.flatMap((node) => [...(node.routes?.get(index) ?? []), node]);
}

function overlayLayers() {
  const layers = collisionGrid?.surfaceLayers;
  if (!layers) return null;
  const { grid } = collisionGrid;
  const lower = mapSurfaceSelect.value === "lower";
  return { grid, surfaces: layers.surfaces, at(column, row) {
    const floors = layers.cells[row * grid.columns + column];
    return floors?.[lower ? 0 : floors.length - 1];
  } };
}

function layeredGraph(options) {
  return collisionGrid?.surfaceLayers && terrainGrid ?
    LayeredTerrain.create(terrainGrid, collisionGrid, mapWidth, mapHeight, options) : null;
}

function edgeCollision(node, via, amphibious = false, vehicleWidth = 0, vehicleHeight = 0) {
  const key = via?.length ? via : node;
  const checks = collisionEdges.get(key) ?? {};
  const mode = `${amphibious}:${vehicleWidth}:${vehicleHeight}`;
  if (!checks[mode]) {
    const points = edgePoints(node, via);
    const graph = layeredGraph({ vehicleWidth, vehicleHeight, waterSpeedKmh: amphibious ? 1 : 0 });
    if (graph) checks[mode] = graph.path(points);
    else {
      const water = Collision.waterGrid(terrainGrid, collisionGrid, amphibious);
      const flooded = !amphibious && water && Collision.path(points, water) === "blocked";
      const footprint = Collision.clearance(collisionGrid, mapWidth, mapHeight, vehicleWidth);
      checks[mode] = flooded ? "water" : Collision.path(points, collisionGrid, amphibious ? water : null, footprint);
    }
    collisionEdges.set(key, checks);
  }
  return checks[mode];
}

function pathCollision(path, index, amphibious, vehicleWidth, vehicleHeight) {
  let status = "clear";
  for (const node of path.slice(1)) {
    const edge = edgeCollision(node, node.routes?.get(index), amphibious, vehicleWidth, vehicleHeight);
    if (edge === "water") return edge;
    if (edge === "blocked" || (edge === "unknown" && status === "clear")) status = edge;
  }
  return status;
}

function sampleTerrain(points, width, height, options) {
  const graph = layeredGraph(options);
  if (graph) return graph.sample(points);
  const heights = Collision.elevations(collisionGrid);
  const ground = heights ? { grid: collisionGrid.grid, heights,
    baseGround: collisionGrid.baseGround, detailBounds: collisionGrid.detailBounds } : null;
  const water = Collision.waterGrid(terrainGrid, collisionGrid, true);
  return Terrain.sampleRoute(points, width, height, terrainGrid, ground, water, collisionGrid?.wadingWater);
}

function samplePathTerrain(path, index, width, height, options) {
  const graph = layeredGraph(options);
  if (graph) return graph.sample(geometryFor(path, index));
  const terrain = { pieces: [], sampledMeters: 0, classifiedMeters: 0, waterMeters: 0 };
  for (const node of path.slice(1)) {
    const via = node.routes?.get(index);
    const key = via?.length ? via : node;
    if (!terrainEdges.has(key)) {
      terrainEdges.set(key, sampleTerrain(edgePoints(node, via), width, height));
    }
    const edge = terrainEdges.get(key);
    terrain.pieces.push(...edge.pieces);
    terrain.sampledMeters += edge.sampledMeters;
    terrain.classifiedMeters += edge.classifiedMeters;
    terrain.waterMeters += edge.waterMeters;
  }
  return terrain;
}

function timeForConditions(model, speed, conditions, waterSpeedKmh) {
  const landTime = (pieces) => model ? Driving.travelTerrainSeconds(pieces, model) :
    pieces.reduce((time, piece) =>
      time + RouteMath.travelSeconds(piece.distance, Math.min(speed * piece.speedFactor, piece.speedLimitKmh)), 0);
  if (!(waterSpeedKmh > 0)) return landTime(conditions);
  let time = 0;
  let landStart = 0;
  for (const [index, piece] of conditions.entries()) {
    if (!piece.water) continue;
    if (index > landStart) time += landTime(conditions.slice(landStart, index));
    time += RouteMath.travelSeconds(piece.distance, waterSpeedKmh);
    landStart = index + 1;
  }
  if (landStart < conditions.length) time += landTime(conditions.slice(landStart));
  return time;
}

function estimatePath(node, width, height) {
  const estimates = routeEstimates.get(node) ?? new Map();
  const pending = [...comparisons].filter(([index]) => !estimates.has(index));
  if (!pending.length) return;
  const path = pathTo(node);
  for (const [index, { model, speed, ground, tracked, waterSpeedKmh, wadingProfile, vehicleWidth, vehicleHeight }] of pending) {
    const distance = width >= 1 && height >= 1 ? RouteMath.routeLength(geometryFor(path, index), width, height) : 0;
    const collision = ground ? pathCollision(path, index, waterSpeedKmh > 0, vehicleWidth, vehicleHeight) : null;
    const { pieces, ...coverage } = distance > 0 && terrainGrid && ground ?
      samplePathTerrain(path, index, width, height, { vehicleWidth, vehicleHeight, waterSpeedKmh }) : {};
    let seconds = null;
    if (distance > 0 && collision !== "blocked" && collision !== "water" && (model || speed >= 0.1)) {
      if (coverage.sampledMeters) {
        seconds = timeForConditions(model, speed, Terrain.drivingConditions(pieces, tracked, wadingProfile), waterSpeedKmh);
      } else {
        seconds = model ? Driving.travelSeconds(distance, model) : RouteMath.travelSeconds(distance, speed);
      }
    }
    estimates.set(index, { distance, seconds, collision, terrain: pieces ? coverage : null });
  }
  routeEstimates.set(node, estimates);
}

function linkEstimate(node, vehicleIndex) {
  const estimate = routeEstimates.get(node)?.get(vehicleIndex);
  if (!estimate || !node.parent) return null;

  const parent = routeEstimates.get(node.parent)?.get(vehicleIndex);
  const startSeconds = node.parent.parent ? parent?.seconds : 0;
  const seconds = Number.isFinite(estimate.seconds) && Number.isFinite(startSeconds)
    ? Math.max(0, estimate.seconds - startSeconds) : null;
  const via = node.routes?.get(vehicleIndex);
  const { ground, waterSpeedKmh, vehicleWidth, vehicleHeight } = comparisons.get(vehicleIndex);
  return {
    seconds,
    collision: ground ? edgeCollision(node, via, waterSpeedKmh > 0, vehicleWidth, vehicleHeight) : null,
  };
}

function updateEstimate() {
  for (const node of route) estimatePath(node, mapWidth, mapHeight);
  const estimates = routeEstimates.get(selectedNode);
  const selectedNumber = route.indexOf(selectedNode) + 1;
  const estimatePathDetail = find("estimate-path");
  estimatePathDetail.hidden = !selectedNumber;
  estimatePathDetail.textContent = selectedNumber > 1 ? `Node 1 → Node ${selectedNumber}` : "Node 1";
  find("empty-vehicles").hidden = comparisons.size > 0;
  const checks = [];
  for (const [index, { card, vehicle, ground, waterSpeedKmh }] of comparisons) {
    const { distance, seconds, collision, terrain } = estimates?.get(index) ?? {};
    if (ground && selectedNode?.parent) checks.push(collision);
    const hasEstimate = seconds > 0 && Number.isFinite(seconds);
    const eta = collision === "water" ? "Blocked by water" : collision === "blocked" ? "Blocked" : selectedNumber === 1 ? "0s" :
      hasEstimate ? RouteMath.formatTime(seconds) : "—";
    const time = card.querySelector(".vehicle-time");
    time.textContent = eta;
    time.setAttribute("aria-label", `${vehicle.name} travel time ${eta}`);
    const average = card.querySelector(".vehicle-average");
    average.textContent = hasEstimate ? `${numeric.format(distance / seconds * 3.6)} km/h avg` : "";
    const distanceOutput = card.querySelector(".vehicle-distance");
    distanceOutput.textContent = collision !== "water" && distance > 0 ? formatDistance(distance) : "";
    const terrainDetail = card.querySelector(".vehicle-terrain");
    terrainDetail.hidden = !ground || !selectedNode?.parent || (!terrain && terrainStatus === "ready");
    if (terrain) {
      const percent = (meters) => Math.min(100, Math.round(meters / distance * 100));
      const water = waterSpeedKmh > 0 && terrain.waterMeters > 0 ? ` · ${percent(terrain.waterMeters)}% water` : "";
      terrainDetail.textContent = `Terrain ${percent(terrain.sampledMeters)}% sampled · ${percent(terrain.classifiedMeters)}% classified${water}.`;
    } else {
      terrainDetail.textContent = terrainStatus === "loading" ? "Loading terrain…" : "Terrain unavailable for this map.";
    }
  }
  const collision = checks.includes("water") ? "water" :
    checks.includes("blocked") ? "blocked" : checks.includes("unknown") ? "unknown" : "clear";
  const collisionDetail = find("collision-detail");
  collisionDetail.hidden = !checks.length;
  collisionDetail.dataset.status = collision === "water" ? "blocked" : collision;
  const collisionMessages = {
    clear: "No blockers detected in sampled collision cells.",
    blocked: "Vehicle collision detected on at least one selected path.",
    unknown: "Part of at least one selected path has no collision sample.",
    water: "Water blocks at least one selected ground route.",
  };
  collisionDetail.textContent = collisionGrid || collision === "water" ? collisionMessages[collision] ?? "" :
    collisionStatus === "loading" ? "Loading collision data…" : "Collision data unavailable for this map.";
  renderRoute();
  renderRouteLabels();
  find("route-node-list").replaceChildren(...route.map((node, index) => {
    const item = document.createElement("li");
    const parent = node.parent ? `, connected to node ${route.indexOf(node.parent) + 1}` : ", start";
    const selection = node === selectedNode ? ", selected" : "";
    const times = [...comparisons].map(([vehicleIndex, { vehicle }]) => {
      const elapsed = `${vehicle.name} (${vehicle.faction}), ${nodeTimeLabel(node, vehicleIndex)} elapsed`;
      if (!showLegTimes.checked || !node.parent) return elapsed;
      return `${elapsed}, ${estimateTimeLabel(linkEstimate(node, vehicleIndex))} from parent`;
    });
    item.textContent = [`Node ${index + 1}${parent}${selection}`, ...times].join(". ");
    return item;
  }));
}

function updateButtons() {
  find("undo").disabled = !edits.length;
  find("clear").disabled = !route.length;
  find("zoom-in").disabled = !drawnWidth || zoom >= 7;
  find("zoom-out").disabled = !drawnWidth || zoom <= 1;
  find("zoom-fit").disabled = !drawnWidth;
  const calibrated = mapWidth >= 1 && mapHeight >= 1;
  const eligible = [...comparisons.values()].some(canAutoRoute);
  const graph = selectedNode && layeredGraph();
  const levels = graph ? graph.levels(selectedNode) : [];
  nodeSurfaceField.hidden = levels.length < 2;
  if (levels.length >= 2) {
    nodeSurfaceSelect.replaceChildren(...levels.map((floor, index) =>
      new Option(`${surfaceLevelName(index, levels.length)} · ${numeric.format(floor.elevation / 10)} m`, index)));
    nodeSurfaceSelect.value = graph.center(graph.at(selectedNode)).layer;
  }
  autoPathButton.disabled = Boolean(routeSearch) || !selectedNode?.parent || !terrainGrid ||
    collisionStatus === "loading" || !eligible || !calibrated;
  removeAutoPathButton.hidden = !selectedNode?.routes?.size;
  if (routeSearch) autoPathStatus.textContent = "Finding route…";
  else if (!selectedNode?.parent) autoPathStatus.textContent = "Select a child node to route from its parent.";
  else if (!calibrated) autoPathStatus.textContent = "Auto-routing needs SDK dimensions for this map.";
  else if (!terrainGrid) autoPathStatus.textContent = terrainStatus === "loading" ? "Loading terrain…" : "Auto-routing needs terrain data for this map.";
  else if (collisionStatus === "loading") autoPathStatus.textContent = "Loading collision data…";
  else if (!eligible) autoPathStatus.textContent = "Add a ground vehicle with a valid speed to auto-route.";
  else autoPathStatus.textContent = "Find a route from the parent node for each selected ground vehicle.";
}

function forgetAutoRoutes(node) {
  for (const via of node.routes?.values() ?? []) {
    terrainEdges.delete(via);
    collisionEdges.delete(via);
  }
  routeEstimates.clear();
}

function setLinkRoutes(node, routes) {
  edits.push({ rerouted: node, routes: node.routes, selection: node });
  forgetAutoRoutes(node);
  node.routes = routes.size ? routes : undefined;
  routeChanged();
}

function surfaceLevelName(index, count) {
  return index === 0 ? "Lower surface" : index === count - 1 ? "Upper surface" : `Surface ${index + 1}`;
}

function changeNodeSurface() {
  if (!selectedNode || nodeSurfaceField.hidden) return;
  const children = route.filter((node) => node === selectedNode || node.parent === selectedNode);
  edits.push({ surfaceNode: selectedNode, layer: selectedNode.layer,
    children: children.map((node) => ({ node, routes: node.routes })), selection: selectedNode });
  selectedNode.layer = Number(nodeSurfaceSelect.value);
  for (const node of children) node.routes = undefined;
  terrainEdges.clear();
  collisionEdges.clear();
  routeEstimates.clear();
  routeChanged();
}

async function autoRouteLink() {
  if (autoPathButton.disabled) return;
  const node = selectedNode;
  const width = mapWidth;
  const height = mapHeight;
  const endpoints = [node.parent, node];
  const canFloat = [...comparisons.values()].some((comparison) => comparison.waterSpeedKmh > 0 && canAutoRoute(comparison));
  const graph = layeredGraph({ vehicleHeight: 0.01, waterSpeedKmh: canFloat ? 1 : 0 });
  const water = Collision.waterGrid(terrainGrid, collisionGrid, canFloat);
  const flooded = !canFloat && endpoints.find((point) => graph ? graph.status(graph.at(point)) === "water" :
    water && Collision.segment(point, point, water) === "blocked");
  if (flooded) {
    autoPathStatus.textContent = `Node ${route.indexOf(flooded) + 1} is in water. Place it on clear ground.`;
    return;
  }
  if (collisionGrid) {
    const unavailable = endpoints.findIndex((point) =>
      (graph ? graph.status(graph.at(point)) : Collision.segment(point, point, collisionGrid, canFloat ? water : null)) !== "clear");
    if (unavailable >= 0) {
      const number = route.indexOf(endpoints[unavailable]) + 1;
      autoPathStatus.textContent = `Node ${number} is in a blocked or unsampled collision cell. Place it on clear ground.`;
      return;
    }
  }
  const search = new AbortController();
  routeSearch = search;
  updateButtons();
  let result;
  try {
    result = await findLinkRoutes(node, width, height, search.signal);
  } catch (error) {
    if (!search.signal.aborted) console.error("Auto-route failed", error);
  } finally {
    if (routeSearch === search) {
      routeSearch = null;
      updateButtons();
    }
  }
  if (search.signal.aborted) return;
  if (!result) {
    autoPathStatus.textContent = "Auto-routing failed. Try the link again.";
    return;
  }
  const { routes, changed, routed, detours, failures, limited } = result;
  if (!routed) {
    autoPathStatus.textContent = limited ? "Search limit reached. Try a shorter link." :
      "No route found through sampled terrain and collision cells. Try a different pair of nodes.";
    return;
  }
  if (changed) setLinkRoutes(node, routes);
  const failed = failures ? ` No route for ${failures}.` : "";
  const stopped = limited ? ` Search limit reached for ${limited}. Try a shorter link.` : "";
  autoPathStatus.textContent = `Routed ${routed} ground ${routed === 1 ? "vehicle" : "vehicles"}. ${detours} using a detour.${failed}${stopped}`;
}

function cancelAutoRoute() {
  routeSearch?.abort();
  routeSearch = null;
}

async function findLinkRoutes(node, width, height, signal) {
  const routes = new Map(node.routes);
  const searchesByDimensions = new Map();
  let routed = 0;
  let detours = 0;
  let failures = 0;
  let limited = 0;
  let changed = false;
  const hasWading = collisionGrid?.wadingWater || terrainGrid.surfaces.some(({ type }) => type === "Water");
  for (const [index, comparison] of comparisons) {
    if (!canAutoRoute(comparison)) continue;
    const { tracked, model, speed, waterSpeedKmh, wadingProfile, vehicleWidth, vehicleHeight } = comparison;
    const speedKmh = model ? model.samples.at(-1).speed * 3.6 : speed;
    // The fixed wading cap changes route costs relative to each vehicle's top speed.
    const key = hasWading ? (wadingProfile ?? `${tracked}:${speedKmh}:${waterSpeedKmh}`) : `${tracked}:${waterSpeedKmh / speedKmh}`;
    const dimensions = `${vehicleWidth}:${vehicleHeight}`;
    const searches = searchesByDimensions.get(dimensions) ?? new Map();
    searchesByDimensions.set(dimensions, searches);
    if (!searches.has(key)) {
      const options = { tracked, speedKmh, waterSpeedKmh, collision: collisionGrid, profile: wadingProfile,
        vehicleWidth, vehicleHeight, signal };
      const result = await AutoPath.findAsync(node.parent, node, terrainGrid, width, height, options);
      if (signal.aborted) return null;
      const straight = result?.direct && result.via.length ? sampleTerrain(edgePoints(node), width, height, options).pieces : null;
      const detour = straight ? sampleTerrain(edgePoints(node, result.via), width, height, options).pieces : null;
      searches.set(key, { result, straight, detour });
    }
    const { result, straight, detour } = searches.get(key);
    if (result?.limit) {
      limited++;
      continue;
    }
    if (!result) {
      failures++;
      continue;
    }
    let via = result.via;
    if (straight) {
      const travelTime = (pieces) =>
        timeForConditions(model, speed, Terrain.drivingConditions(pieces, tracked, wadingProfile), waterSpeedKmh);
      if (travelTime(straight) <= travelTime(detour)) via = [];
    }
    routed++;
    if (via.length) detours++;
    const previous = routes.get(index);
    if (!previous || previous.length !== via.length || previous.some(({ x, y, layer }, point) =>
      x !== via[point].x || y !== via[point].y || layer !== via[point].layer)) {
      routes.set(index, via);
      changed = true;
    }
  }
  return { routes, changed, routed, detours, failures, limited };
}

function removeAutoRoute() {
  if (!selectedNode?.routes?.size) return;
  setLinkRoutes(selectedNode, new Map());
  autoPathStatus.textContent = "Auto-routes removed.";
  const focusTarget = autoPathButton.disabled ? viewport : autoPathButton;
  focusTarget.focus({ preventScroll: true });
}

function mapLabel(x, y, label, className) {
  const text = document.createElementNS(svgNamespace, "text");
  text.setAttribute("x", x);
  text.setAttribute("y", y);
  text.setAttribute("class", className);
  text.textContent = label;
  return text;
}

function nodeTimeLabel(node, vehicleIndex) {
  if (!node.parent) return "0s";
  return estimateTimeLabel(routeEstimates.get(node)?.get(vehicleIndex));
}

function estimateTimeLabel(estimate) {
  if (estimate?.collision === "blocked" || estimate?.collision === "water") return "Blocked";
  const seconds = estimate?.seconds;
  if (!Number.isFinite(seconds)) return "—";
  return seconds === 0 ? "0s" : RouteMath.formatTime(seconds);
}

function linkMidpoint(points) {
  const distances = RouteMath.legDistances(points, drawnWidth, drawnHeight);
  let remaining = distances.reduce((total, distance) => total + distance, 0) / 2;
  for (const [index, distance] of distances.entries()) {
    if (distance > 0 && remaining <= distance) {
      const start = points[index];
      const end = points[index + 1];
      const fraction = remaining / distance;
      return { x: start.x + (end.x - start.x) * fraction, y: start.y + (end.y - start.y) * fraction };
    }
    remaining -= distance;
  }
  return points[0];
}

function renderLinkTimes(markers, node) {
  const groups = new Map();
  const hasAutoRoute = [...comparisons.keys()].some((index) => node.routes?.has(index));
  for (const [index, { color }] of comparisons) {
    const via = node.routes?.get(index);
    if (!via && hasAutoRoute) continue;
    const estimate = linkEstimate(node, index);
    if (estimate?.collision === "water") continue;
    const point = linkMidpoint(edgePoints(node, via));
    const x = point.x * drawnWidth;
    const y = point.y * drawnHeight;
    const key = `${x},${y}`;
    const group = groups.get(key) ?? { x, y, times: [] };
    const time = estimateTimeLabel(estimate);
    group.times.push({ color, time: Number.isFinite(estimate?.seconds) ? `+${time}` : time });
    groups.set(key, group);
  }
  for (const { x, y, times } of groups.values()) {
    const startY = Math.max(10, y - 7 - (times.length - 1) * 15);
    for (const [index, { color, time }] of times.entries()) {
      const label = mapLabel(x, startY + index * 15, time, "node-time link-time");
      label.setAttribute("text-anchor", "middle");
      label.style.color = color;
      markers.append(label);
    }
  }
}

function renderRouteLabels() {
  const markers = document.createDocumentFragment();
  if (showLegTimes.checked) {
    for (const node of route) {
      if (node.parent) renderLinkTimes(markers, node);
    }
  }
  route.forEach((point, index) => {
    const x = point.x * drawnWidth;
    const y = point.y * drawnHeight;
    const marker = document.createElementNS(svgNamespace, "circle");
    marker.setAttribute("cx", x);
    marker.setAttribute("cy", y);
    marker.setAttribute("r", 11);
    if (point === selectedNode) marker.setAttribute("class", "selected-node");
    markers.append(marker, mapLabel(x, y, String(index + 1), "node-number"));
    const height = (comparisons.size - 1) * 15;
    const startY = Math.max(8, Math.min(y - height / 2, drawnHeight - height - 8));
    const labelOnLeft = x > drawnWidth - 86;
    let row = 0;
    for (const [vehicleIndex, { color }] of comparisons) {
      const elapsed = mapLabel(x + (labelOnLeft ? -15 : 15), startY + row * 15, nodeTimeLabel(point, vehicleIndex), "node-time");
      elapsed.setAttribute("text-anchor", labelOnLeft ? "end" : "start");
      elapsed.style.color = color;
      markers.append(elapsed);
      row++;
    }
  });
  find("markers").replaceChildren(markers);
}

function renderRoute() {
  const position = ({ x, y }) => `${x * drawnWidth},${y * drawnHeight}`;
  const pathData = (points) => points.map((point, index) => `${index ? "L" : "M"}${position(point)}`).join(" ");
  const selected = new Set(pathTo(selectedNode));
  const manual = [];
  const selectedManual = [];
  const shadow = new Set();
  const blocked = new Set();
  const automatic = document.createDocumentFragment();
  for (const node of route) {
    if (!node.parent) continue;
    const groups = new Map();
    const straight = pathData(edgePoints(node));
    const hasAutoRoute = [...comparisons.keys()].some((index) => node.routes?.has(index));
    let hasManual = !comparisons.size && edgeCollision(node) !== "water";
    for (const [index, { color, ground, waterSpeedKmh, vehicleWidth, vehicleHeight }] of comparisons) {
      const via = node.routes?.get(index);
      if (!via && hasAutoRoute) continue;
      const obstruction = ground ? edgeCollision(node, via, waterSpeedKmh > 0, vehicleWidth, vehicleHeight) : null;
      if (obstruction === "water") continue;
      const d = via ? pathData(edgePoints(node, via)) : straight;
      if (via) {
        const group = groups.get(d) ?? [];
        group.push(color);
        groups.set(d, group);
      } else {
        hasManual = true;
      }
      if (obstruction === "blocked") blocked.add(d);
    }
    if (hasManual) {
      manual.push(straight);
      shadow.add(straight);
      if (selected.has(node)) selectedManual.push(straight);
    }
    for (const [d, colors] of groups) {
      shadow.add(d);
      const edge = document.createElementNS(svgNamespace, "path");
      edge.setAttribute("d", d);
      edge.setAttribute("class", selected.has(node) ? "vehicle-route selected-vehicle-route" : "vehicle-route");
      edge.style.color = colors.length === 1 ? colors[0] : "var(--accent)";
      automatic.append(edge);
    }
  }
  find("route-shadow").setAttribute("d", [...shadow].join(" "));
  find("route-line").setAttribute("d", manual.join(" "));
  find("selected-route").setAttribute("d", selectedManual.join(" "));
  find("vehicle-routes").replaceChildren(automatic);
  find("blocked-route").setAttribute("d", [...blocked].join(" "));
  cursor.setAttribute("cx", keyboardPoint.x * drawnWidth);
  cursor.setAttribute("cy", keyboardPoint.y * drawnHeight);
  cursor.setAttribute("visibility", keyboardActive ? "visible" : "hidden");
}

function routeChanged() {
  cancelAutoRoute();
  const number = route.indexOf(selectedNode) + 1;
  find("route-status").textContent = number ? `Node ${number} selected · ${route.length} ${route.length === 1 ? "node" : "nodes"}` : "Add node 1.";
  updateEstimate();
  updateButtons();
}

function clearRoute() {
  finishGesture();
  route.length = 0;
  selectedNode = null;
  edits.length = 0;
  routeEstimates.clear();
  terrainEdges.clear();
  collisionEdges.clear();
  routeChanged();
}

function undo() {
  finishGesture();
  if (!edits.length) return;
  const { index, removed, children, selection, rerouted, routes, surfaceNode, layer } = edits.pop();
  if (surfaceNode) {
    surfaceNode.layer = layer;
    for (const child of children) child.node.routes = child.routes;
    terrainEdges.clear();
    collisionEdges.clear();
    routeEstimates.clear();
  } else if (rerouted) {
    forgetAutoRoutes(rerouted);
    rerouted.routes = routes;
  } else if (removed) {
    route.splice(index, 0, removed);
    for (const child of children) {
      child.node.parent = removed;
      child.node.routes = child.routes;
    }
    routeEstimates.clear();
    terrainEdges.clear();
    collisionEdges.clear();
  } else {
    const [added] = route.splice(index, 1);
    routeEstimates.delete(added);
    terrainEdges.delete(added);
    collisionEdges.delete(added);
  }
  selectedNode = selection;
  routeChanged();
}

function positionMap() {
  const maxLeft = viewport.clientWidth - drawnWidth;
  const maxTop = viewport.clientHeight - drawnHeight;
  left = maxLeft > 0 ? maxLeft / 2 : Math.max(maxLeft, Math.min(left, 0));
  mapTop = maxTop > 0 ? maxTop / 2 : Math.max(maxTop, Math.min(mapTop, 0));
  stage.style.transform = `translate(${left}px, ${mapTop}px)`;
  updateMapCursorLabel();
}

function layoutMap(nextZoom, anchorX, anchorY) {
  if (!stage.classList.contains("ready")) return;
  const x = drawnWidth ? (anchorX - left) / drawnWidth : 0.5;
  const y = drawnHeight ? (anchorY - mapTop) / drawnHeight : 0.5;
  const imageWidth = Number(image.getAttribute("width"));
  const imageHeight = Number(image.getAttribute("height"));
  const fit = Math.min(viewport.clientWidth / imageWidth, viewport.clientHeight / imageHeight);
  zoom = Math.max(1, Math.min(nextZoom, 7));
  drawnWidth = imageWidth * fit * zoom;
  drawnHeight = imageHeight * fit * zoom;
  left = anchorX - x * drawnWidth;
  mapTop = anchorY - y * drawnHeight;
  stage.style.width = `${drawnWidth}px`;
  stage.style.height = `${drawnHeight}px`;
  overlay.setAttribute("viewBox", `0 0 ${drawnWidth} ${drawnHeight}`);
  find("zoom-fit").textContent = `${Math.round(zoom * 100)}%`;
  positionMap();
  renderRoute();
  renderRouteLabels();
  updateButtons();
}

function centerZoom(level) {
  layoutMap(level, viewport.clientWidth / 2, viewport.clientHeight / 2);
}

function fitMap() {
  drawnWidth = 0;
  drawnHeight = 0;
  centerZoom(1);
}

function localPoint(event) {
  const bounds = viewport.getBoundingClientRect();
  return { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
}

function mapPoint(point) {
  return { x: (point.x - left) / drawnWidth, y: (point.y - mapTop) / drawnHeight };
}

function inside({ x, y }) {
  return x >= 0 && x <= 1 && y >= 0 && y <= 1;
}

function tileSpeedLabel({ ground, model, speed, tracked, waterSpeedKmh, wadingProfile }, surface, deepWater, wadingDepthCm, obstruction) {
  if (ground) {
    if (obstruction === "blocked") return "Blocked";
    if (deepWater) return waterSpeedKmh > 0 ? `${numeric.format(waterSpeedKmh)} km/h` : "Blocked by water";
    if (terrainStatus === "loading" || collisionStatus === "loading") return "Loading tile data…";
    if (!surface && wadingDepthCm === 0) return "No terrain sample";
  }
  const flatSpeed = model ? model.samples.at(-1).speed * 3.6 : speed;
  if (!(flatSpeed >= 0.1)) return "Speed unavailable";
  const tileSpeed = ground ? flatSpeed * Terrain.paceForSurface(surface, tracked) : flatSpeed;
  if (ground && wadingDepthCm !== 0) {
    const gear = Terrain.wadingGear(wadingDepthCm, wadingProfile);
    const cap = Terrain.wadingSpeedLimitKmh(wadingDepthCm, wadingProfile);
    const estimate = gear ? `wading estimate, gear ${gear}` : "wading estimate";
    return `${numeric.format(Math.min(tileSpeed, cap))} km/h (${estimate})`;
  }
  return `${numeric.format(tileSpeed)} km/h${model ? "" : " (estimate)"}`;
}

function updateMapCursorLabel() {
  const showTerrain = !terrainOverlay.hidden && paintedTerrain;
  const showHeight = !heightOverlay.hidden && paintedHeight;
  const showCollision = !collisionOverlay.hidden && paintedCollision;
  const showSpeed = speedOverlayToggle.getAttribute("aria-pressed") === "true";
  if ((!showTerrain && !showHeight && !showCollision && !showSpeed) || !drawnWidth || !drawnHeight) {
    mapCursorLabel.hidden = true;
    return;
  }
  const point = terrainPointer ? localPoint(terrainPointer) : keyboardActive
    ? { x: left + keyboardPoint.x * drawnWidth, y: mapTop + keyboardPoint.y * drawnHeight }
    : null;
  const normalized = point && mapPoint(point);
  if (!point || point.x < 0 || point.x >= viewport.clientWidth || point.y < 0 || point.y >= viewport.clientHeight ||
      !inside(normalized)) {
    mapCursorLabel.hidden = true;
    return;
  }
  const lines = [];
  const layers = overlayLayers();
  const floor = layers?.at(Math.min(layers.grid.columns - 1, Math.floor(normalized.x * layers.grid.columns)),
    Math.min(layers.grid.rows - 1, Math.floor(normalized.y * layers.grid.rows)));
  if (showTerrain) {
    const surface = floor ? floor[5] >= 150 ? { type: "Water" } : layers.surfaces[floor[3]] :
      Terrain.surfaceAt(normalized.x, normalized.y, paintedTerrain, paintedWater);
    lines.push(surface ? surfaceName(surface.type) : "No terrain sample");
  }
  if (showHeight) {
    const height = floor ? floor[0] / 10 : Terrain.elevationAt(normalized.x, normalized.y, paintedHeight);
    lines.push(height === null ? "No elevation sample" : `Elevation · ${numeric.format(height)} m`);
  }
  if (showCollision) {
    const status = Collision.overlayLabelAt(normalized.x, normalized.y, paintedCollision, paintedCollisionWater, layers);
    lines.push(`Collision · ${status}`);
    if (floor?.[4] > 0) lines.push(`Clearance · ${numeric.format(floor[4] / 100)} m`);
  }
  if (showSpeed) {
    if (!comparisons.size) {
      lines.push("Add a vehicle to see tile speeds");
    } else {
      const water = Collision.waterGrid(terrainGrid, collisionGrid);
      const deepWater = floor ? floor[5] >= 150 : water && Collision.segment(normalized, normalized, water) === "blocked";
      const obstruction = Collision.segment(normalized, normalized, collisionGrid);
      const surface = terrainGrid && Terrain.surfaceAt(normalized.x, normalized.y, terrainGrid, collisionGrid?.water);
      const wadingDepthCm = Terrain.wadingDepthAt(normalized.x, normalized.y, collisionGrid?.wadingWater, surface);
      for (const comparison of comparisons.values()) {
        const requiredHeight = Math.ceil(comparison.vehicleHeight * 100) || 245;
        const headroom = requiredHeight + (deepWater && comparison.waterSpeedKmh > 0 ? floor?.[5] ?? 0 : 0);
        const blocked = floor ? floor[4] !== null && floor[4] < headroom ? "blocked" : "clear" : obstruction;
        const result = tileSpeedLabel(comparison, floor ? layers.surfaces[floor[3]] : surface,
          deepWater, floor ? floor[5] : wadingDepthCm, blocked);
        lines.push(`${comparison.vehicle.name} · ${result}`);
      }
    }
  }
  const label = lines.join("\n");
  if (mapCursorLabel.textContent !== label) mapCursorLabel.textContent = label;
  mapCursorLabel.hidden = false;
  const gap = 12;
  const width = mapCursorLabel.offsetWidth;
  const height = mapCursorLabel.offsetHeight;
  const x = point.x + gap + width <= viewport.clientWidth ? point.x + gap : Math.max(0, point.x - gap - width);
  const y = point.y + gap + height <= viewport.clientHeight ? point.y + gap : Math.max(0, point.y - gap - height);
  mapCursorLabel.style.left = `${x}px`;
  mapCursorLabel.style.top = `${y}px`;
}

function nodeIndexAt(point) {
  let nearest = -1;
  let radius = 14;
  route.forEach((node, index) => {
    const distance = Math.hypot((node.x - point.x) * drawnWidth, (node.y - point.y) * drawnHeight);
    if (distance <= radius) {
      nearest = index;
      radius = distance;
    }
  });
  return nearest;
}

function selectOrAddNode(point) {
  const index = nodeIndexAt(point);
  if (index >= 0) {
    selectedNode = route[index];
  } else {
    edits.push({ index: route.length, selection: selectedNode });
    selectedNode = { ...point, parent: selectedNode };
    const levels = layeredGraph()?.levels(point);
    if (levels?.length > 1) selectedNode.layer = mapSurfaceSelect.value === "lower" ? 0 : levels.length - 1;
    route.push(selectedNode);
  }
  routeChanged();
}

function removeNodeAt(point) {
  const nearest = nodeIndexAt(point);
  if (nearest < 0) return;
  const [removed] = route.splice(nearest, 1);
  const children = route.filter((node) => node.parent === removed);
  const parent = removed.parent ?? children[0] ?? null;
  edits.push({ index: nearest, removed, children: children.map((node) => ({ node, routes: node.routes })), selection: selectedNode });
  for (const child of children) {
    child.parent = child === parent ? null : parent;
    child.routes = undefined;
  }
  if (selectedNode === removed) selectedNode = parent;
  routeEstimates.clear();
  terrainEdges.clear();
  collisionEdges.clear();
  routeChanged();
}

function finishGesture() {
  if (!gesture) return;
  const { id } = gesture;
  gesture = null;
  if (viewport.hasPointerCapture(id)) viewport.releasePointerCapture(id);
}

function setMode(nextMode) {
  finishGesture();
  mode = nextMode;
  find("draw").setAttribute("aria-pressed", mode === "draw");
  find("pan").setAttribute("aria-pressed", mode === "pan");
  viewport.classList.toggle("pan", mode === "pan");
}

viewport.addEventListener("pointerdown", (event) => {
  if (!drawnWidth || event.button !== 0 || gesture) return;
  const position = localPoint(event);
  const point = mapPoint(position);
  if (mode === "draw" && !inside(point)) return;
  viewport.focus({ preventScroll: true });
  keyboardActive = false;
  terrainPointer = event.pointerType === "touch" ? null : { clientX: event.clientX, clientY: event.clientY };
  gesture = { id: event.pointerId, position, moved: false };
  viewport.setPointerCapture(event.pointerId);
  renderRoute();
  updateMapCursorLabel();
});

viewport.addEventListener("pointermove", (event) => {
  terrainPointer = event.pointerType === "touch" ? null : { clientX: event.clientX, clientY: event.clientY };
  if (gesture?.id === event.pointerId) {
    const position = localPoint(event);
    if (mode === "pan") {
      left += position.x - gesture.position.x;
      mapTop += position.y - gesture.position.y;
      gesture.position = position;
      positionMap();
      return;
    }
    if (Math.hypot(position.x - gesture.position.x, position.y - gesture.position.y) > 5) gesture.moved = true;
  }
  updateMapCursorLabel();
});

viewport.addEventListener("pointerleave", () => {
  terrainPointer = null;
  updateMapCursorLabel();
});

for (const eventName of ["pointerup", "pointercancel", "lostpointercapture"]) {
  viewport.addEventListener(eventName, (event) => {
    if (gesture?.id !== event.pointerId) return;
    if (eventName === "pointerup" && mode === "draw" && !gesture.moved) {
      const position = localPoint(event);
      const point = mapPoint(position);
      if (inside(point) && Math.hypot(position.x - gesture.position.x, position.y - gesture.position.y) <= 5) {
        selectOrAddNode(point);
      }
    }
    finishGesture();
  });
}

viewport.addEventListener("contextmenu", (event) => {
  if (!drawnWidth || gesture || event.button !== 2) return;
  event.preventDefault();
  removeNodeAt(mapPoint(localPoint(event)));
});

viewport.addEventListener("wheel", (event) => {
  if (!drawnWidth || gesture || !event.deltaY || event.ctrlKey) return;
  event.preventDefault();
  const { x, y } = localPoint(event);
  layoutMap(zoom * (event.deltaY < 0 ? 1.2 : 1 / 1.2), x, y);
}, { passive: false });

viewport.addEventListener("keydown", (event) => {
  if (!drawnWidth || gesture) return;
  const directions = { ArrowUp: [0, -1], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowRight: [1, 0] };
  if (Object.hasOwn(directions, event.key)) {
    const [dx, dy] = directions[event.key];
    keyboardActive = true;
    terrainPointer = null;
    keyboardPoint.x = Math.max(0, Math.min(1, keyboardPoint.x + dx * 12 / drawnWidth));
    keyboardPoint.y = Math.max(0, Math.min(1, keyboardPoint.y + dy * 12 / drawnHeight));
    const x = left + keyboardPoint.x * drawnWidth;
    const y = mapTop + keyboardPoint.y * drawnHeight;
    left += Math.max(10 - x, 0) + Math.min(viewport.clientWidth - 10 - x, 0);
    mapTop += Math.max(10 - y, 0) + Math.min(viewport.clientHeight - 10 - y, 0);
    positionMap();
    renderRoute();
  } else if ((event.key === "Enter" || event.key === " ") && mode === "draw") {
    keyboardActive = true;
    terrainPointer = null;
    selectOrAddNode(keyboardPoint);
    updateMapCursorLabel();
  } else if (event.key === "Delete" && keyboardActive) {
    removeNodeAt(keyboardPoint);
  } else if (event.key === "+" || event.key === "=") {
    centerZoom(zoom * 1.5);
  } else if (event.key === "-") {
    centerZoom(zoom / 1.5);
  } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
    undo();
  } else {
    return;
  }
  event.preventDefault();
});

viewport.addEventListener("blur", () => {
  keyboardActive = false;
  renderRoute();
  updateMapCursorLabel();
});

if (sdk?.maps.length && vehicles?.length) {
  find("version").textContent = `SDK ${sdk.version}`;
  for (const map of sdk.maps) mapSelect.add(new Option(map.name, map.name));
  mapSelect.value = sdk.maps.some((map) => map.name === "Yehorivka") ? "Yehorivka" : sdk.maps[0].name;
  vehicles.forEach(({ faction }, index) => {
    if (!vehiclesByFaction.has(faction)) {
      vehiclesByFaction.set(faction, []);
      factionSelect.add(new Option(faction, faction));
    }
    vehiclesByFaction.get(faction).push(index);
  });
  mapSelect.addEventListener("change", selectMap);
  factionSelect.addEventListener("change", selectFaction);
  vehicleSelect.addEventListener("change", selectVehicle);
  addVehicleButton.addEventListener("click", addVehicle);
  autoPathButton.addEventListener("click", autoRouteLink);
  removeAutoPathButton.addEventListener("click", removeAutoRoute);
  nodeSurfaceSelect.addEventListener("change", changeNodeSurface);
  mapSurfaceSelect.addEventListener("change", () => {
    paintedTerrain = paintedHeight = paintedCollision = null;
    updateMapOverlays();
  });
  showLegTimes.addEventListener("change", updateEstimate);
  terrainOverlayToggle.addEventListener("click", () => {
    const active = terrainOverlayToggle.getAttribute("aria-pressed") !== "true";
    terrainOverlayToggle.setAttribute("aria-pressed", String(active));
    if (active) heightOverlayToggle.setAttribute("aria-pressed", "false");
    updateMapOverlays();
  });
  heightOverlayToggle.addEventListener("click", () => {
    const active = heightOverlayToggle.getAttribute("aria-pressed") !== "true";
    heightOverlayToggle.setAttribute("aria-pressed", String(active));
    if (active) terrainOverlayToggle.setAttribute("aria-pressed", "false");
    updateMapOverlays();
  });
  collisionOverlayToggle.addEventListener("click", () => {
    collisionOverlayToggle.setAttribute("aria-pressed", String(collisionOverlayToggle.getAttribute("aria-pressed") !== "true"));
    updateMapOverlays();
  });
  speedOverlayToggle.addEventListener("click", () => {
    speedOverlayToggle.setAttribute("aria-pressed", String(speedOverlayToggle.getAttribute("aria-pressed") !== "true"));
    updateMapCursorLabel();
  });
  find("draw").addEventListener("click", () => setMode("draw"));
  find("pan").addEventListener("click", () => setMode("pan"));
  find("undo").addEventListener("click", undo);
  find("clear").addEventListener("click", clearRoute);
  find("zoom-out").addEventListener("click", () => centerZoom(zoom / 1.5));
  find("zoom-in").addEventListener("click", () => centerZoom(zoom * 1.5));
  find("zoom-fit").addEventListener("click", fitMap);
  new ResizeObserver(() => centerZoom(zoom)).observe(viewport);
  selectFaction();
  selectMap();
} else {
  for (const control of document.querySelectorAll("button, input, select")) control.disabled = true;
  find("map-heading").textContent = "Route map";
  mapMessage.hidden = false;
  mapMessage.textContent = "SDK data is missing. See the README to export it.";
}
