"""Export sampled vehicle collision cells from Squad gameplay worlds."""

from array import array
from base64 import b64decode, b64encode
from contextlib import contextmanager
import gzip
import json
import math
import os
from pathlib import Path
import re
import runpy
import sys
from tempfile import NamedTemporaryFile

import unreal


ROOT = Path(__file__).resolve().parents[1]
TERRAIN = runpy.run_path(str(Path(__file__).with_name("export-terrain.py")))
COLLIDERS = runpy.run_path(str(Path(__file__).with_name("export-collider-objects.py")))
PROFILE = "Vehicle"
TRACE = unreal.SystemLibrary
DEBUG = unreal.DrawDebugTrace.NONE
SURFACE_NAMES = re.compile(
    r"(?:^|[^a-z])(?:road|bridge(?:small|medium|large|long|short)?|railbridge|asphalt|street|overpass|viaduct)"
    r"\d*(?:v\d+)?(?:[^a-z]|$)", re.I)
TUNNEL_FLOOR_NAMES = re.compile(r"tunnel.*(?:floor|ground)|(?:floor|ground).*tunnel", re.I)
ROCK_MESH_NAMES = re.compile(r"rock(?!et)|boulder|cliff|sandstone", re.I)
BUILDING_MESH_NAMES = re.compile(r"apartment|barn|barracks|building|bunker|factory|garage|hangar|house|office|shed|wall|warehouse", re.I)
DEEP_WATER_CM = 150
WADING_WATER_CM = 10
# Tallil's water crossings are shallow enough for ground vehicles.
SHALLOW_WATER_MAPS = {"Tallil Outskirts"}
WATER_OUTPUT = ROOT / "water-data.js"
WATER_ASSIGNMENT = "window.squadWaterData = "
WADING_OUTPUT = ROOT / "wading-water-data.js"
WADING_ASSIGNMENT = "window.squadWadingWaterData = "
# Harju's bridge and both approaches, in meters from the minimap's upper left.
DETAIL_BOUNDS_METERS = {"Harju": (2392, 1528, 2540, 1652)}
# Harju's two bridges and their approaches.
LAYER_BOUNDS_METERS = {"Harju": (2392, 1450, 2830, 1652), "Al Basrah": (2308, 945, 2470, 1983)}
# Each lane gives its row bounds, midpoint column, column change per row,
# deck elevation in centimeters, and a point on the original deck for its material.
BELAYA_BRIDGE_LANES = (
    ("rail bridge", 1516, 1578, 1270, -1, -30280, (1278.5, 1540.5)),
    ("wooden bridge", 1614, 1638, 873.825, -0.85, -30335, (871.5, 1628.5)),
)
BLACK_COAST_BRIDGE_BARRIERS = {
    "SM_The_Green_Bridge_Supports", "SM_Bridge_Stone_Railing_01", "SM_Bridge_Stone_Railing_End",
}
BLACK_COAST_BRIDGE_RAMPS = {"SM_BL_Floor_4x1", "SM_BL_Floor_4x2"}
BLACK_COAST_BRIDGE_MESHES = BLACK_COAST_BRIDGE_BARRIERS | {"SM_The_Green_Bridge", "SM_BL_Floor_4x1"}


def support_profile(component, actor, cache, *, tunnel_floors=False):
    if component not in cache:
        kind = component.get_class().get_name()
        label = actor.get_actor_label() if actor else ""
        mesh = TERRAIN["SDK"]["property_value"](component, "static_mesh")
        mesh_name = mesh.get_name() if mesh else ""
        # Harju's drivable track splines belong to the same actor as the landscape heightfield.
        track_spline = mesh_name == "Tracks_x3" and isinstance(component, unreal.SplineMeshComponent)
        name = f"{label} {mesh_name}"
        roadway = track_spline or mesh_name == "FootBridge" or bool(
            SURFACE_NAMES.search(name) or (tunnel_floors and TUNNEL_FLOOR_NAMES.search(name)))
        deck_z = None
        ramp = False
        if mesh_name in BLACK_COAST_BRIDGE_MESHES and actor and actor.get_path_name().startswith("/BlackCoast/"):
            if mesh_name == "SM_The_Green_Bridge":
                # The steel truss has upward faces above and below the deck at the mesh pivot.
                deck_z = component.get_world_location().z
            if mesh_name in BLACK_COAST_BRIDGE_BARRIERS:
                roadway = False
            ramp = mesh_name == "SM_BL_Floor_4x1" and label in BLACK_COAST_BRIDGE_RAMPS
        cache[component] = (kind.startswith("Landscape"), roadway or ramp, deck_z, ramp)
    return cache[component]


def layer_zone_actors():
    actor_subsystem = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)
    zone_types = (unreal.SQTeamPrep, unreal.SQProtectionZone)
    return [actor for actor in actor_subsystem.get_all_level_actors() if isinstance(actor, zone_types)]


def river_splines(name):
    if name != "Belaya Pass":
        return set()
    actors = unreal.get_editor_subsystem(unreal.EditorActorSubsystem).get_all_level_actors()
    return {component for actor in actors if isinstance(actor, unreal.LandscapeProxy)
            for component in actor.get_components_by_class(unreal.SplineMeshComponent)
            if component.is_collision_enabled()
            and (mesh := TERRAIN["SDK"]["property_value"](component, "static_mesh")) is not None
            and mesh.get_name() == "SM_env_river"}


@contextmanager
def ignore_river_obstacles(components):
    # Belaya's river splines use WorldStatic. Keep them available to component water traces.
    channel = unreal.CollisionChannel.ECC_VEHICLE
    responses = {}
    try:
        for component in components:
            responses[component] = component.get_collision_response_to_channel(channel)
            component.set_collision_response_to_channel(channel, unreal.CollisionResponseType.ECR_IGNORE)
        yield
    finally:
        for component, response in responses.items():
            component.set_collision_response_to_channel(channel, response)


def trace_water_surface(component, start, end, river):
    # The river's complex surface gives the water level. Its simple hull can sit higher.
    trace = component.line_trace_component
    if river:
        return trace(start, end, True, False, False)
    return trace(start, end, False, False, False) or trace(start, end, True, False, False)


def find_support(world, x, y, cache, ignored_actors=()):
    ignored = list(ignored_actors)
    start = unreal.Vector(x, y, 250000)
    end = unreal.Vector(x, y, -250000)
    below_spline = False
    while start.z > end.z:
        hit = TRACE.line_trace_single_by_profile(world, start, end, PROFILE, True, ignored, DEBUG, False)
        if hit is None:
            return None
        blocking, _, _, _, _, impact, _, normal, _, actor, component, *_ = hit.to_tuple()
        if not blocking or actor is None or component is None or actor in ignored:
            return None
        landscape, roadway, deck_z, _ = support_profile(component, actor, cache)
        on_deck = deck_z is None or abs(impact.z - deck_z) <= 30
        if landscape or (roadway and on_deck and normal.z >= 0.7):
            # Keep overhead meshes on the same actor visible to the clearance probe.
            return impact.z, normal, actor if landscape and not below_spline else None
        if deck_z is not None or (isinstance(component, unreal.SplineMeshComponent) and isinstance(actor, unreal.LandscapeProxy)):
            # Resume below the hit to reach the deck or ground owned by this actor.
            step = 25 if impact.z >= start.z - 1 else 1
            start = unreal.Vector(x, y, min(start.z, impact.z) - step)
            below_spline = below_spline or deck_z is None
        else:
            ignored.append(actor)
    return None


def vehicle_rock_components():
    rocks = set()
    for actor in unreal.get_editor_subsystem(unreal.EditorActorSubsystem).get_all_level_actors():
        for component in actor.get_components_by_class(unreal.StaticMeshComponent):
            mesh = component.get_editor_property("static_mesh")
            if (mesh and ROCK_MESH_NAMES.search(mesh.get_name()) and component.is_collision_enabled()
                    and component.get_collision_response_to_channel(unreal.CollisionChannel.ECC_VEHICLE)
                    == unreal.CollisionResponseType.ECR_BLOCK):
                rocks.add(component)
    return rocks


def overlaps_rock(world, x, y, z, rise, dx, dy, ignored, rocks):
    # The regular sweep starts 45 cm above the support plane. An overlap also sees bodies
    # that surround the starting box, such as a tall boulder rooted in the ground.
    lower, upper = z + 5, z + rise + 45
    center = unreal.Vector(x, y, (lower + upper) / 2)
    extent = unreal.Vector(dx / 2, dy / 2, (upper - lower) / 2)
    object_types = [unreal.ObjectTypeQuery.OBJECT_TYPE_QUERY1, unreal.ObjectTypeQuery.OBJECT_TYPE_QUERY2]
    hits = TRACE.box_overlap_components(world, center, extent, object_types, unreal.StaticMeshComponent, ignored)
    return any(component in rocks for component in hits or ())


def check_cell(world, x, y, dx, dy, cache, ignored_actors=(), rocks=None):
    support = find_support(world, x, y, cache, ignored_actors)
    if support is None:
        return "?", -32768
    z, normal, landscape = support
    # Raise the probe enough to clear the support plane at the uphill corner.
    rise = (abs(normal.x) * dx + abs(normal.y) * dy) / (2 * max(normal.z, 0.7))
    center = unreal.Vector(x, y, z + 145 + rise)
    end = unreal.Vector(x, y, center.z - 1)
    extent = unreal.Vector(dx / 2, dy / 2, 100)
    ignored = list(ignored_actors)
    if landscape:
        ignored.append(landscape)
    hit = TRACE.box_trace_single_by_profile(world, center, end, extent, unreal.Rotator(), PROFILE,
                                           False, ignored, DEBUG, False)
    blocked = ((hit is not None and hit.to_tuple()[0])
               or (rocks and overlaps_rock(world, x, y, z, rise, dx, dy, ignored_actors, rocks)))
    return ("#" if blocked else "."), round(z / 10)


def scan_water(collision, columns, rows, bounds, minimum_depth_cm, include_unsupported, *, record_depth=False):
    heights = array("h")
    heights.frombytes(b64decode(collision["elevationDmInt16Le"]))
    if sys.byteorder != "little":
        heights.byteswap()
    x_min, x_max = sorted((bounds.min.x, bounds.max.x))
    y_min, y_max = sorted((bounds.min.y, bounds.max.y))
    dx = (x_max - x_min) / columns
    dy = (y_max - y_min) / rows
    xs = [x_min + (column + 0.5) * dx for column in range(columns)]
    ys = [y_min + (row + 0.5) * dy for row in range(rows)]
    water = bytearray(columns * rows)
    # Vehicle traces can pass through overlap-only water, so trace the water components directly.
    water_components = []
    river = river_splines(collision["map"])
    for actor in unreal.get_editor_subsystem(unreal.EditorActorSubsystem).get_all_level_actors():
        for component in actor.get_components_by_class(unreal.PrimitiveComponent):
            if ((component in river or component.get_collision_object_type() == unreal.CollisionChannel.ECC_WATER)
                    and component.get_collision_enabled() != unreal.CollisionEnabled.NO_COLLISION):
                water_components.append(component)
    unreal.log(f"Squad collision: {collision['map']} has {len(water_components)} water components.")
    for component in water_components:
        is_river = component in river
        center, extent, _ = TRACE.get_component_bounds(component)
        top = center.z + extent.z + 10
        bottom = center.z - extent.z - 10
        first_column = max(0, math.ceil((center.x - extent.x - x_min) / dx - 0.5))
        last_column = min(columns, math.floor((center.x + extent.x - x_min) / dx - 0.5) + 1)
        first_row = max(0, math.ceil((center.y - extent.y - y_min) / dy - 0.5))
        last_row = min(rows, math.floor((center.y + extent.y - y_min) / dy - 0.5) + 1)
        for row in range(first_row, last_row):
            y = ys[row]
            for column in range(first_column, last_column):
                index = row * columns + column
                height = heights[index]
                if (water[index] and not record_depth) or (height == -32768 and not include_unsupported):
                    continue
                cutoff = bottom if height == -32768 else max(bottom, height * 10 + minimum_depth_cm)
                if cutoff >= top:
                    continue
                start, end = unreal.Vector(xs[column], y, top), unreal.Vector(xs[column], y, cutoff)
                hit = trace_water_surface(component, start, end, is_river)
                if hit is not None:
                    if record_depth:
                        depth_cm = round(hit[0].z - height * 10)
                        water[index] = max(water[index], min(255, max(minimum_depth_cm, depth_cm)))
                    else:
                        water[index] = 1
    return water


def water_spans(water):
    spans = []
    for index, (cell, previous) in enumerate(zip(water + b"\0", b"\0" + water)):
        if cell != previous:
            spans.append(index)
    return spans


def write_water_grid(output, assignment, name, grid, format_comment):
    data = {}
    if output.exists():
        source = output.read_text(encoding="utf-8")
        data = json.loads(source.split(assignment, 1)[1].strip().removesuffix(";"))
    data[name] = grid
    lines = [f"  {json.dumps(name)}: {json.dumps(value, separators=(',', ':'))}" for name, value in sorted(data.items())]
    bundle = (
        "// Generated by tools/export-collision.ps1 -Water.\n"
        f"// {format_comment}\n"
        + assignment + "{\n" + ",\n".join(lines) + "\n};\n"
    )
    with NamedTemporaryFile(mode="w", encoding="utf-8", newline="\n", dir=ROOT, delete=False) as stream:
        temporary = Path(stream.name)
        stream.write(bundle)
    try:
        temporary.replace(output)
    finally:
        temporary.unlink(missing_ok=True)


def export_water(entry, bounds):
    name = entry["name"]
    source = (ROOT / "maps" / name / "collision.js").read_text(encoding="utf-8")
    collision = json.loads(source.split("document.currentScript.collisionData = ", 1)[1].strip().removesuffix(";"))
    columns, rows = (collision["grid"][key] for key in ("columns", "rows"))
    deep = b"" if name in SHALLOW_WATER_MAPS else scan_water(collision, columns, rows, bounds, DEEP_WATER_CM, True)
    wading = scan_water(collision, columns, rows, bounds, WADING_WATER_CM, False, record_depth=True)
    write_water_grid(WATER_OUTPUT, WATER_ASSIGNMENT, name, [columns, rows, *water_spans(deep)],
                     "Each map stores columns, rows, and pairs of flattened cell offsets [start, end).")
    payload = b64encode(gzip.compress(wading, mtime=0)).decode("ascii") if any(wading) else ""
    write_water_grid(WADING_OUTPUT, WADING_ASSIGNMENT, name, [columns, rows, payload],
                     "Each map stores columns, rows, and gzip-compressed centimeter depths (0 = no depth sample, 255 = 255 cm or more).")
    count = len(wading) - wading.count(0)
    unreal.log(f"Squad collision: {name} has {sum(deep)} deep water cells and {count} sampled water depths.")


def sample_grid(world, x_min, y_min, columns, row_count, dx, dy, cache, ignored_actors, rocks=None):
    rows = []
    heights = array("h")
    for row in range(row_count):
        y = y_min + (row + 0.5) * dy
        cells = []
        for column in range(columns):
            status, height = check_cell(world, x_min + (column + 0.5) * dx, y, dx, dy, cache, ignored_actors, rocks)
            cells.append(status)
            heights.append(height)
        rows.append("".join(cells))
    if sys.byteorder != "little":
        heights.byteswap()
    return {"rows": rows, "elevationDmInt16Le": b64encode(heights.tobytes()).decode("ascii")}


def export_detail(world, metadata, x_min, y_min, dx, dy, cache, ignored_actors):
    left, top, right, bottom = DETAIL_BOUNDS_METERS[metadata["map"]]
    column, row = math.floor(left * 100 / dx), math.floor(top * 100 / dy)
    scale = math.ceil(max(dx, dy) / 100)
    columns = (math.ceil(right * 100 / dx) - column) * scale
    rows = (math.ceil(bottom * 100 / dy) - row) * scale
    x, y = x_min + column * dx, y_min + row * dy
    bounds = unreal.Box(unreal.Vector(x, y, -250000),
                        unreal.Vector(x + columns * dx / scale, y + rows * dy / scale, 250000))
    detail = sample_grid(world, x, y, columns, rows, dx / scale, dy / scale, cache, ignored_actors)
    detail["map"] = metadata["map"]
    deep = scan_water(detail, columns, rows, bounds, DEEP_WATER_CM, True)
    wading = scan_water(detail, columns, rows, bounds, WADING_WATER_CM, False, record_depth=True)
    del detail["map"]
    detail.update(column=column, row=row, scale=scale, columns=columns,
                  waterSpans=water_spans(deep), wadingDepthCm=b64encode(wading).decode("ascii"))
    return detail


def stacked_supports(world, x, y, cache, ignored):
    start = unreal.Vector(x, y, 250000)
    end = unreal.Vector(x, y, -250000)
    supports = []
    # Continue below every hit so a bridge, tunnel shell, or spline cannot hide another floor.
    for _ in range(32):
        hit = TRACE.line_trace_single_by_profile(world, start, end, PROFILE, True, ignored, DEBUG, False)
        if hit is None:
            break
        blocking, _, _, _, _, impact, _, normal, material, actor, component, _, _, _, _, face, *_ = hit.to_tuple()
        if not blocking or actor is None or component is None:
            break
        landscape, roadway, deck_z, ramp = support_profile(component, actor, cache, tunnel_floors=True)
        on_deck = deck_z is None or abs(impact.z - deck_z) <= 30
        if (landscape or roadway) and on_deck and normal.z >= 0.7:
            # Adjacent triangles and overlapping road meshes can describe the same floor.
            if not supports or supports[-1][0].z - impact.z >= 110:
                supports.append((impact, normal, component, material, face))
            if ramp:
                # The ramp replaces the riverbed as the floor at the bridge exit.
                break
        step = 25 if impact.z >= start.z - 1 else 1
        start = unreal.Vector(x, y, min(start.z, impact.z) - step)
    return supports


def layered_rows(columns, rows, dx, dy, regions):
    intervals = {}
    for x0, y0, x1, y1 in regions:
        left, right = max(0, math.floor(x0 / dx)), min(columns, math.ceil(x1 / dx))
        top, bottom = max(0, math.floor(y0 / dy)), min(rows, math.ceil(y1 / dy))
        if left >= right or top >= bottom:
            continue
        for row in range(top, bottom):
            intervals.setdefault(row, []).append((left, right))
    for row, spans in intervals.items():
        merged = []
        for left, right in sorted(spans):
            if merged and left <= merged[-1][1]:
                merged[-1] = (merged[-1][0], max(right, merged[-1][1]))
            else:
                merged.append((left, right))
        intervals[row] = merged
    return intervals


def black_coast_building_regions(x_min, y_min):
    buildings, regions = set(), []
    actors = unreal.get_editor_subsystem(unreal.EditorActorSubsystem).get_all_level_actors()
    for actor in actors:
        if actor.get_class().get_name() == "InstancedFoliageActor":
            continue
        for component in actor.get_components_by_class(unreal.StaticMeshComponent):
            mesh = component.get_editor_property("static_mesh")
            if (not mesh or not component.is_collision_enabled()
                    or not (BUILDING_MESH_NAMES.search(mesh.get_name()) or "/Buildings/" in mesh.get_path_name())
                    or component.get_collision_response_to_channel(unreal.CollisionChannel.ECC_VEHICLE)
                    != unreal.CollisionResponseType.ECR_BLOCK):
                continue
            buildings.add(component)
            if isinstance(component, unreal.InstancedStaticMeshComponent):
                box = mesh.get_bounding_box()
                radius = math.hypot(*(max(abs(getattr(box.min, axis)), abs(getattr(box.max, axis))) for axis in "xyz"))
                for index in range(component.get_instance_count()):
                    transform = component.get_instance_transform(index, True)
                    if transform is None:
                        continue
                    p, scale = transform.translation, transform.scale3d
                    extent = radius * max(abs(scale.x), abs(scale.y), abs(scale.z)) + 100
                    regions.append((p.x - extent - x_min, p.y - extent - y_min,
                                    p.x + extent - x_min, p.y + extent - y_min))
            else:
                center, extent, _ = TRACE.get_component_bounds(component)
                regions.append((center.x - extent.x - x_min - 100, center.y - extent.y - y_min - 100,
                                center.x + extent.x - x_min + 100, center.y + extent.y - y_min + 100))
    return buildings, regions


def detailed_building_clearance(world, x, y, z, right, down, dx, dy, ignored, buildings):
    rise = (abs(right) * dx + abs(down) * dy) / 2
    start = unreal.Vector(x, y, z + 145 + rise)
    hit = TRACE.box_trace_single_by_profile(world, start, unreal.Vector(x, y, start.z - 1),
                                           unreal.Vector(dx / 2, dy / 2, 100), unreal.Rotator(),
                                           PROFILE, True, ignored, DEBUG, False)
    if hit is not None and (result := hit.to_tuple())[0] and result[10] in buildings:
        # Keep the measured height when the box reaches the underside of a roof.
        return max(0, math.floor(result[5].z - z)) if result[7].z < -0.5 else 0
    # The body probe starts 45 cm above the support. Check structural faces below it,
    # where a wall or foundation can be detectable even if the body starts inside it.
    start.z = z + 25 + rise
    hit = TRACE.box_trace_single_by_profile(world, start, unreal.Vector(x, y, start.z - 1),
                                           unreal.Vector(dx / 2, dy / 2, 20), unreal.Rotator(),
                                           PROFILE, True, ignored, DEBUG, False)
    if hit is not None and (result := hit.to_tuple())[0] and result[10] in buildings and abs(result[7].z) < 0.5:
        return 0
    return None


def enclosed_ground_cells(rows, candidates, layered_cells, ground_floors):
    columns = len(rows[0])

    def is_open(index, status):
        floor = ground_floors.get(index)
        return floor[4] != 0 if floor is not None else status != "#" or index in layered_cells

    pending = set()
    for row, spans in candidates.items():
        for column in (column for left, right in spans for column in range(left, right)):
            index = row * columns + column
            if index in ground_floors or (rows[row][column] == "." and index not in layered_cells):
                if is_open(index, rows[row][column]):
                    pending.add(index)
    while pending:
        pocket = [pending.pop()]
        visited = {pocket[0]}
        enclosed = True
        for index in pocket:
            row, column = divmod(index, columns)
            # Routes cannot move diagonally through a blocked corner.
            for y, x in ((row - 1, column), (row + 1, column), (row, column - 1), (row, column + 1)):
                if not (0 <= y < len(rows) and 0 <= x < columns):
                    enclosed = False
                    continue
                neighbor = y * columns + x
                if neighbor in pending:
                    pending.remove(neighbor)
                    visited.add(neighbor)
                    pocket.append(neighbor)
                elif neighbor not in visited and is_open(neighbor, rows[y][x]):
                    # Unknown ground and separate floors may contain exits.
                    enclosed = False
        if enclosed:
            yield from pocket


def block_enclosed_building_cells(world, metadata, candidates, x_min, y_min, dx, dy,
                                  ignored, buildings, support_cache, region):
    rows = metadata["rows"]
    columns = metadata["grid"]["columns"]
    layers = metadata.get("surfaceLayers") or {}
    layered_cells = layers.get("cells", {})
    # A single landscape floor is part of the ground despite its recorded overhead clearance.
    ground_floors = {index: floors[0] for index, floors in layered_cells.items()
                     if len(floors) == 1 and layers["surfaces"][floors[0][3]]["source"] == "landscape"}
    blocked_rows = {}
    blocked = 0
    for index in enclosed_ground_cells(rows, candidates, layered_cells, ground_floors):
        row, column = divmod(index, columns)
        x_offset, y_offset = (column + 0.5) * dx, (row + 0.5) * dy
        if region and not (region[0] <= x_offset / 100 < region[2] and region[1] <= y_offset / 100 < region[3]):
            continue
        x, y = x_min + x_offset, y_min + y_offset
        support = find_support(world, x, y, support_cache, ignored)
        if support is None:
            continue
        # A building roof distinguishes its enclosed interior from an open courtyard.
        start, end = unreal.Vector(x, y, 250000), unreal.Vector(x, y, support[0] + 45)
        hit = TRACE.line_trace_single_by_profile(world, start, end, PROFILE, True, ignored, DEBUG, False)
        if hit is None or not (result := hit.to_tuple())[0] or result[10] not in buildings:
            continue
        if row not in blocked_rows:
            blocked_rows[row] = list(rows[row])
        blocked_rows[row][column] = "#"
        if index in ground_floors:
            ground_floors[index][4] = 0
        blocked += 1
    for row, line in blocked_rows.items():
        rows[row] = "".join(line)
    return blocked


def refine_black_coast_buildings(world, metadata, bounds, region=None):
    if metadata["map"] != "Black Coast":
        return
    grid = metadata["grid"]
    columns, rows = grid["columns"], grid["rows"]
    dx, dy = grid["columnSpacingMeters"] * 100, grid["rowSpacingMeters"] * 100
    x_min, y_min = min(bounds.min.x, bounds.max.x), min(bounds.min.y, bounds.max.y)
    buildings, regions = black_coast_building_regions(x_min, y_min)
    cells = (metadata.get("surfaceLayers") or {}).get("cells", {})
    ignored = layer_zone_actors()
    support_cache = {}
    blocked = tightened = 0
    candidates = layered_rows(columns, rows, dx, dy, regions)
    for row, spans in candidates.items():
        y_offset = (row + 0.5) * dy
        if region and not region[1] <= y_offset / 100 < region[3]:
            continue
        line = list(metadata["rows"][row])
        for column in (column for left, right in spans for column in range(left, right)):
            x_offset = (column + 0.5) * dx
            if region and not region[0] <= x_offset / 100 < region[2]:
                continue
            x, y = x_min + x_offset, y_min + y_offset
            index = row * columns + column
            floors = cells.get(index)
            if floors is None and line[column] == ".":
                support = find_support(world, x, y, support_cache, ignored)
                if support is None:
                    continue
                z, normal, landscape = support
                normal_z = max(normal.z, 0.7)
                clearance = detailed_building_clearance(world, x, y, z, normal.x / normal_z, normal.y / normal_z,
                                                        dx, dy, ignored + ([landscape] if landscape else []), buildings)
                if clearance is not None and clearance < 245:
                    line[column] = "#"
                    blocked += 1
            for floor in floors or ():
                if floor[4] == 0:
                    continue
                clearance = detailed_building_clearance(world, x, y, floor[0] * 10, floor[1] / 1000, floor[2] / 1000,
                                                        dx, dy, ignored, buildings)
                if clearance is not None and (floor[4] is None or clearance < floor[4]):
                    floor[4] = clearance
                    tightened += 1
        metadata["rows"][row] = "".join(line)
    enclosed = block_enclosed_building_cells(world, metadata, candidates, x_min, y_min, dx, dy,
                                            ignored, buildings, support_cache, region)
    unreal.log(f"Squad collision: Black Coast detailed buildings marked {blocked} ground cells, "
               f"refined {tightened} floors and blocked {enclosed} enclosed cells.")


def overhead_clearance(world, x, y, z, normal, dx, dy, ignored, rocks=None):
    rise = (abs(normal.x) * dx + abs(normal.y) * dy) / (2 * normal.z)
    if rocks and overlaps_rock(world, x, y, z, rise, dx, dy, ignored, rocks):
        return 0
    bottom = z + 45 + rise
    start = unreal.Vector(x, y, bottom + 1)
    end = unreal.Vector(x, y, max(bottom + 1, z + 1201))
    extent = unreal.Vector(dx / 2, dy / 2, 1)
    hit = TRACE.box_trace_single_by_profile(world, start, end, extent, unreal.Rotator(), PROFILE,
                                           False, ignored, DEBUG, False)
    if hit is None or not (result := hit.to_tuple())[0]:
        return None
    # An overlap at the foot of the probe is an obstacle, not usable headroom.
    return max(0, math.floor(result[4].z - 1 - z)) if not result[1] else 0


def belaya_bridge_decks(world, grid, bounds, region, ignored):
    if grid["columnSpacingMeters"] != 1 or grid["rowSpacingMeters"] != 1:
        return {}
    x_min, y_min = min(bounds.min.x, bounds.max.x), min(bounds.min.y, bounds.max.y)
    verified = {}
    for lane in BELAYA_BRIDGE_LANES:
        if region and (region[3] <= lane[1] or region[1] >= lane[2]):
            continue
        verified.update(verify_belaya_bridge_deck(world, grid, x_min, y_min, region, ignored, lane))
    return verified


def verify_belaya_bridge_deck(world, grid, x_min, y_min, region, ignored, lane):
    name, top, bottom, midpoint, slope, z, anchor = lane
    rotation = unreal.Rotator(roll=0, pitch=0, yaw=math.degrees(math.atan2(-1, -slope)))
    column_radius = 3

    def point(x, y, height):
        return unreal.Vector(x_min + x * 100, y_min + y * 100, height)

    def lane_x(y):
        return midpoint + (y - (top + bottom) / 2) * slope

    def hit(start, end, extent):
        result = TRACE.box_trace_single_by_profile(world, start, end, extent, rotation, PROFILE,
                                                   False, ignored, DEBUG, False)
        return values if result is not None and (values := result.to_tuple())[0] else None

    # Check the whole lane, with the same 45 cm step allowance as a standard cell.
    # Include the outside corners of the 1 m cells in the lateral clearance sweep.
    half_width = (column_radius + (1 + abs(slope)) / 2) * 100 / math.hypot(1, slope)
    for clearance in (400, 245):
        middle = z + (45 + clearance) / 2
        if hit(point(lane_x(bottom), bottom, middle), point(lane_x(top), top, middle),
               unreal.Vector(135, half_width, (clearance - 45) / 2)) is None:
            break
    else:
        unreal.log_warning(f"Squad collision: Belaya's {name} lane did not pass its clearance sweep.")
        return {}

    # A short downward box can contact the deck across seams in the mesh.
    cells = set()
    support_cache = {}
    for row in range(top, min(bottom, grid["rows"])):
        x = lane_x(row + 0.5)
        for column in range(math.ceil(x - column_radius - 0.5), math.floor(x + column_radius - 0.5) + 1):
            if not 0 <= column < grid["columns"]:
                continue
            if region and not (region[0] <= column + 0.5 < region[2] and region[1] <= row + 0.5 < region[3]):
                continue
            support = hit(point(column + 0.5, row + 0.5, z + 45), point(column + 0.5, row + 0.5, z - 46),
                          unreal.Vector(95, 105, 1))
            if (support is not None and support[10] is not None
                    and any(support_profile(support[10], support[9], support_cache)[:2])):
                cells.add(row * grid["columns"] + column)
    if not cells:
        return {}
    anchor_x, anchor_y = anchor
    floors = stacked_supports(world, x_min + anchor_x * 100, y_min + anchor_y * 100, {}, ignored)
    deck = next((floor for floor in floors if abs(floor[0].z - z) < 30), None)
    if deck is None:
        return {}
    unreal.log(f"Squad collision: verified {len(cells)} cells on Belaya's {name} lane.")
    return dict.fromkeys(cells, (z, clearance, deck))


def apply_bridge_decks_to_grid(metadata, bridge_decks):
    if not bridge_decks:
        return
    columns = metadata["grid"]["columns"]
    heights = array("h")
    heights.frombytes(b64decode(metadata["elevationDmInt16Le"]))
    if sys.byteorder != "little":
        heights.byteswap()
    rows = {}
    for index, (z, _, _) in bridge_decks.items():
        row, column = divmod(index, columns)
        if row not in rows:
            rows[row] = list(metadata["rows"][row])
        rows[row][column] = "."
        heights[index] = round(z / 10)
    for row, values in rows.items():
        metadata["rows"][row] = "".join(values)
    if sys.byteorder != "little":
        heights.byteswap()
    metadata["elevationDmInt16Le"] = b64encode(heights.tobytes()).decode("ascii")


def export_layers(world, metadata, bounds, region, names, rocks=None, river=(), bridge_decks=None):
    grid = metadata["grid"]
    dx, dy = grid["columnSpacingMeters"] * 100, grid["rowSpacingMeters"] * 100
    x_min, y_min = min(bounds.min.x, bounds.max.x), min(bounds.min.y, bounds.max.y)
    ignored = layer_zone_actors()
    ignored_set = set(ignored)
    support_cache, base_support_cache, indices, material_cache = {}, {}, {}, {}
    water = []
    regions = []
    configured = region or LAYER_BOUNDS_METERS.get(metadata["map"])
    if configured:
        regions.append(tuple(offset * 100 for offset in configured))
    if bridge_decks and not region:
        for index in bridge_decks:
            row, column = divmod(index, grid["columns"])
            regions.append((column * dx, row * dy, (column + 1) * dx, (row + 1) * dy))
    for actor in unreal.get_editor_subsystem(unreal.EditorActorSubsystem).get_all_level_actors():
        if actor in ignored_set:
            continue
        for component in actor.get_components_by_class(unreal.PrimitiveComponent):
            if not component.is_collision_enabled():
                continue
            is_river = component in river
            if is_river or component.get_collision_object_type() == unreal.CollisionChannel.ECC_WATER:
                center, extent, _ = TRACE.get_component_bounds(component)
                water.append((component, center, extent, is_river))
            elif not region:
                landscape, roadway, _, _ = support_profile(component, actor, support_cache, tunnel_floors=True)
                if not landscape and roadway:
                    center, extent, _ = TRACE.get_component_bounds(component)
                    # Include cells adjacent to the mesh for clearance at the edges of a crossing.
                    padding = 200
                    regions.append((center.x - extent.x - x_min - padding, center.y - extent.y - y_min - padding,
                                    center.x + extent.x - x_min + padding, center.y + extent.y - y_min + padding))
    candidate_rows = layered_rows(grid["columns"], grid["rows"], dx, dy, regions)
    if region and not candidate_rows:
        raise ValueError("Layer bounds do not overlap the collision grid.")
    count = sum(right - left for spans in candidate_rows.values() for left, right in spans)
    unreal.log(f"Squad collision: {metadata['map']} has {count} candidate cells for stacked surfaces.")
    if not candidate_rows:
        return None
    left = min(spans[0][0] for spans in candidate_rows.values())
    right = max(spans[-1][1] for spans in candidate_rows.values())
    top, bottom = min(candidate_rows), max(candidate_rows) + 1
    paint_grids = {}
    paint_grid = {"columns": right - left, "rows": bottom - top,
                  "columnSpacingMeters": dx / 100, "rowSpacingMeters": dy / 100,
                  "topLeftWorldCm": [x_min + left * dx, y_min + top * dy]}
    surfaces = []
    cells = {}
    for row, spans in sorted(candidate_rows.items()):
        y = y_min + (row + 0.5) * dy
        for column in (index for start, end in spans for index in range(start, end)):
            x = x_min + (column + 0.5) * dx
            index = row * grid["columns"] + column
            floors = stacked_supports(world, x, y, support_cache, ignored)
            deck = bridge_decks and bridge_decks.get(index)
            if deck:
                z, verified_clearance, (_, _, component, material, face) = deck
                # Keep the separately sampled ground and other floors under the deck.
                upper = (unreal.Vector(x, y, z), unreal.Vector(0, 0, 1), component, material, face)
                floors = [upper] + [floor for floor in floors if floor[0].z <= z - 110]
            if not floors:
                continue
            sampled_floors = floors[1:] if deck else floors
            clearances = [overhead_clearance(world, x, y, floor[0].z, floor[1], dx, dy, ignored, rocks)
                          for floor in sampled_floors]
            if deck:
                clearances.insert(0, verified_clearance)
            elif len(floors) == 1 and clearances[0] is None:
                # The base scan cannot replace an exposed tunnel floor at the portal.
                component = floors[0][2]
                if any(support_profile(component, component.get_owner(), base_support_cache)[:2]):
                    continue
            water_height = -math.inf
            for component, center, extent, is_river in water:
                if abs(x - center.x) <= extent.x and abs(y - center.y) <= extent.y:
                    start = unreal.Vector(x, y, center.z + extent.z + 10)
                    end = unreal.Vector(x, y, center.z - extent.z - 10)
                    hit = trace_water_surface(component, start, end, is_river)
                    if hit is not None:
                        water_height = max(water_height, hit[0].z)
            levels = []
            for (impact, normal, component, material, face), clearance in zip(floors, clearances):
                painted = None
                if (metadata["map"] in TERRAIN["PAINTED_LANDSCAPE_MAPS"] and material is None
                        and isinstance(component, unreal.LandscapeHeightfieldCollisionComponent)):
                    materials, samples = TERRAIN["sample_landscape_materials"](
                        metadata["map"], component, paint_grid, paint_grids)
                    painted = materials[samples[(row - top) * (right - left) + column - left]]
                surface = TERRAIN["surface_id"](component, material, face, names, surfaces, indices, material_cache,
                                                painted)
                depth = round(water_height - impact.z) if water_height - impact.z >= WADING_WATER_CM else 0
                levels.append([round(impact.z / 10), round(-1000 * normal.x / normal.z),
                               round(-1000 * normal.y / normal.z), surface, clearance, depth])
            cells[index] = levels[::-1]
    unreal.log(f"Squad collision: sampled {len(cells)} layered cells in {metadata['map']}, "
               f"{sum(len(levels) > 1 for levels in cells.values())} with separate floors.")
    return {"surfaces": surfaces, "cells": cells} if cells else None


def write_collision(output, metadata):
    layers = metadata.get("surfaceLayers")
    header = json.dumps({key: value for key, value in metadata.items() if key != "surfaceLayers"},
                        indent=2, allow_nan=False)
    if layers:
        header = header[:-2] + ',\n  "surfaceLayers": ' + json.dumps(layers, separators=(",", ":"), allow_nan=False) + "\n}"
    with NamedTemporaryFile(mode="w", encoding="utf-8", newline="\n", dir=output.parent, delete=False) as stream:
        temporary = Path(stream.name)
        stream.write("// Generated by tools/export-collision.py.\n")
        stream.write(f"document.currentScript.collisionData = {header};\n")
    try:
        temporary.replace(output)
    finally:
        temporary.unlink(missing_ok=True)


def export_map(entry, spacing, collider_objects=False, water=False, layers=False, layer_bounds=None):
    layer_path = entry.get("sourceLayer")
    if not layer_path:
        raise ValueError(f"{entry['name']} has no calibrated SDK layer.")
    layer = unreal.load_asset(layer_path)
    bounds = TERRAIN["SDK"]["property_value"](layer, "MinimapCornersPosition")
    if not bounds or not bounds.is_valid:
        raise ValueError(f"{layer_path} has no valid minimap bounds.")
    x_min, x_max = sorted((bounds.min.x, bounds.max.x))
    y_min, y_max = sorted((bounds.min.y, bounds.max.y))
    columns = math.ceil((x_max - x_min) / (spacing * 100))
    row_count = math.ceil((y_max - y_min) / (spacing * 100))
    if min(columns, row_count) < 1:
        raise ValueError(f"{layer_path} has empty minimap bounds.")
    dx, dy = (x_max - x_min) / columns, (y_max - y_min) / row_count
    area = unreal.Box(unreal.Vector(x_min, y_min, -250000), unreal.Vector(x_max, y_max, 250000))
    world_path = layer_path.replace("/Gameplay_Layer_Data/", "/Gameplay_Layers/")
    world = TERRAIN["load_map"](world_path, area)
    if water:
        export_water(entry, bounds)
        return
    if collider_objects:
        COLLIDERS["export_colliders"](world_path, entry["name"], (x_min, y_min, x_max, y_max),
                                      ROOT / "maps" / entry["name"] / "colliders.ndjson.gz")
        return
    river = river_splines(entry["name"])
    with ignore_river_obstacles(river):
        export_solid_collision(entry, world, world_path, bounds, columns, row_count, dx, dy, layers, layer_bounds, river)


def export_solid_collision(entry, world, world_path, bounds, columns, row_count, dx, dy, layers, layer_bounds, river):
    x_min, y_min = min(bounds.min.x, bounds.max.x), min(bounds.min.y, bounds.max.y)
    output = ROOT / "maps" / entry["name"] / "collision.js"
    rocks = vehicle_rock_components() if entry["name"] == "Anvil" else None
    if rocks:
        unreal.log(f"Squad collision: Anvil checks {len(rocks)} vehicle-blocking rock components for ground overlaps.")
    if layers:
        source = output.read_text(encoding="utf-8")
        metadata = json.loads(source.split("document.currentScript.collisionData = ", 1)[1].strip().removesuffix(";"))
        grid = metadata["grid"]
        if max(grid["columnSpacingMeters"], grid["rowSpacingMeters"]) > 1:
            raise ValueError("Layer export needs an existing 1 m collision grid.")
    else:
        metadata = None
    grid = metadata["grid"] if metadata else {
        "columns": columns, "rows": row_count, "columnSpacingMeters": dx / 100, "rowSpacingMeters": dy / 100}
    ignored_actors = layer_zone_actors()
    bridge_decks = belaya_bridge_decks(world, grid, bounds, layer_bounds, ignored_actors) if entry["name"] == "Belaya Pass" else None
    if layers or max(dx, dy) <= 100:
        project = Path(unreal.Paths.convert_relative_path_to_full(unreal.Paths.project_dir()))
        layer_data = export_layers(world, metadata or {"map": entry["name"], "grid": grid},
                                   bounds, layer_bounds, TERRAIN["surface_names"](project), rocks, river, bridge_decks)
        if layers:
            metadata["surfaceLayers"] = layer_data
            apply_bridge_decks_to_grid(metadata, bridge_decks)
            refine_black_coast_buildings(world, metadata, bounds, layer_bounds)
            write_collision(output, metadata)
            return
    else:
        layer_data = None
    cache = {}
    unreal.log(f"Squad collision: {entry['name']} ignores {len(ignored_actors)} layer-specific staging and protection actors.")
    samples = sample_grid(world, x_min, y_min, columns, row_count, dx, dy, cache, ignored_actors, rocks)
    metadata = {"schemaVersion": 1, "map": entry["name"], "sourceWorld": world_path, "profile": PROFILE,
                "grid": grid, **samples}
    apply_bridge_decks_to_grid(metadata, bridge_decks)
    rows = samples["rows"]
    unknown = sum(row.count("?") for row in rows)
    if unknown == columns * row_count:
        raise RuntimeError(f"No support surfaces were found in {world_path}.")
    if entry["name"] in DETAIL_BOUNDS_METERS and max(dx, dy) > 100:
        metadata["detail"] = export_detail(world, metadata, x_min, y_min, dx, dy, cache, ignored_actors)
    if layer_data:
        metadata["surfaceLayers"] = layer_data
    refine_black_coast_buildings(world, metadata, bounds)
    blocked = sum(row.count("#") for row in rows)
    write_collision(output, metadata)
    unreal.log(f"Squad collision: wrote {output} ({blocked} blocked, {unknown} unknown of {columns * row_count}).")


def main():
    options = json.loads(os.environ["SQUAD_COLLISION_OPTIONS"])
    source = (ROOT / "sdk-data.js").read_text(encoding="utf-8")
    entries = json.loads(source.split("window.squadSdkData = ", 1)[1].strip().removesuffix(";"))["maps"]
    by_name = {entry["name"]: entry for entry in entries}
    for name in dict.fromkeys(options["maps"]):
        if name not in by_name:
            raise ValueError(f"Unknown map: {name}.")
        export_map(by_name[name], options["spacingMeters"], options.get("colliderObjects", False),
                   options.get("water", False), options.get("layers", False), options.get("layerBoundsMeters"))
        if options.get("water"):
            unreal.SystemLibrary.collect_garbage()
    unreal.log("Squad collision: completed export.")


if __name__ == "__main__":
    main()
