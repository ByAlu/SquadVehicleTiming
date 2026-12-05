# Squad Vehicle Timing

Open `index.html` in a browser. The planner runs locally using the bundled SDK catalog and the repository's minimaps.

1. In the right sidebar, choose a map and a faction, select a vehicle, and click **Add vehicle**. Repeat across factions to compare vehicles on the same route. Each selected vehicle has a color shared by its name and node times.
2. Click the minimap in Draw mode to add a numbered node. Select an existing node and click an empty spot to start a new branch from it. Right-click a node to remove it and reconnect its children to its parent. If you remove node 1, its first child becomes the new start. Undo reverses the last addition or removal.
3. The ETA and average speed update as you draw or change vehicles. The node labels and sidebar always show elapsed time from the start. Turn on **Show time between nodes** in the right sidebar to add travel times on the links. For ground vehicles, the estimate uses the map's terrain where available. Choose a vehicle configuration if prompted. Ground vehicles without a usable driving profile use your average speed on firm, flat ground as the starting point.
4. Use **Terrain overlay** above the map to show the SDK's sampled surface types and their color legend. The cursor label shows the surface under the pointer or keyboard cursor. Unsampled areas show the original minimap. Turn on **Speed overlay** to see each selected vehicle's estimated top speed at the cursor. On land, the estimate uses the tile's surface on level ground, with the vehicle's configured baseline as a fallback when an SDK driving profile is unavailable. Shallow water uses a wading estimate. Deep-water tiles show the amphibious cruising speed or a blocked status. Scroll over the map to zoom around your pointer. Use Pan to move the map and the percentage button to fit the whole map again.
5. Turn on **Collision overlay** to highlight solid obstacles, deep water, and cells where the collision scan found no ground sample. Clear cells stay transparent. The pointer and keyboard cursor show the collision status of the current cell.
6. To auto-route a link, select its destination node and click **Auto-route link**. The planner searches from the node's parent for every selected ground vehicle and displays their routes. Different detours use their vehicles' colors, and identical paths share a line. **Remove auto-route** restores the straight link for every vehicle. Undo reverses either change.

## Refresh the SDK data

Run this from the repository in PowerShell. Use `-SdkRoot` if Squad Editor is installed elsewhere.

```powershell
.\tools\export-sdk.ps1 -SdkRoot 'C:\SqSDK\SquadEditor'
```

The exporter runs the installed Unreal Editor Python commandlet. It writes one JSON file per vehicle to `vehicles/<faction>/<SDK row>.json` and rebuilds `vehicles/catalog.js` for direct browser launch. It reads the faction vehicle tables for display names and map icons. Running the SDK export again refreshes those JSON files from the SDK.

After editing vehicle JSON files, rebuild the browser catalog with `python tools/export-sdk.py --build-vehicles`. This command runs without the Squad SDK.

The exporter writes minimap world dimensions to `sdk-data.js` using the gameplay layers' `MinimapCornersPosition` property. The planner uses these dimensions directly for distance, travel time, and auto-routing. Maps without SDK dimensions support drawing routes.

## Vehicle physics data

Look for `sdkPhysics` in the individual vehicle JSON files. The exporter follows the SDK's vehicle settings to each Blueprint variant and reads its assigned movement configuration. Variants that share the same configuration are grouped. Each profile names its source Blueprint and, where available, its configuration asset.

- `body` includes configured mass in kg, aerodynamic coefficients, and slope-assist settings.
- `engine` includes RPM limits, the torque setting, engine rev rates, braking effect, and the torque curve. Inline curves use Unreal's struct text format, which retains the curve keys and interpolation settings. External curves name the SDK asset.
- `transmission`, `wheels`, and `tracks` record gearing, shift settings, radii in centimeters, and available braking and friction settings.
- `noSlipRpmLimitKmh` is a calculated forward or reverse speed at the engine's RPM limit, using the gearing and wheel or sprocket radius. It assumes no slip and enough power to reach the RPM limit. It is provided for ground movement where those inputs are available.

The SDK vehicle stats table has no rows in v10.6.1. Measured acceleration from rest, achievable top speed, and braking distance require a running vehicle under specified surface, slope, and driving conditions. A profile with only a Blueprint or movement class indicates that the extractor could link the variant but could not read a compatible motion configuration.

## Terrain data

Turn on **Height overlay** to color the map by elevation. The cursor shows the sampled elevation in meters relative to the map origin.

Export the terrain grid for one or more maps from the repository in PowerShell. New exports default to 1 m spacing. Use `-SpacingMeters` for a coarser grid and a faster export.

```powershell
.\tools\export-terrain.ps1 -Map 'Logar Valley'
```

Omit `-Map` to export the maps with calibrated SDK bounds in `sdk-data.js`. The editor loads the gameplay worlds locally and writes `maps/<map>/terrain.js`. Loading a map for the first time may take several minutes while Unreal builds cached assets.

The rows follow the minimap from top to bottom and the cells from left to right. Each cell samples the center of its grid square. Use `floor(u × columns)` and `floor(v × rows)` for normalized minimap coordinates, clamping the right and bottom edges to the last column and row. The grid metadata gives the world origin, directions, and actual sample spacing.

Each hit stores **world Z in decimeters**, **grade to the right**, **grade downward**, and a **surface index**. The elevation datum is the Unreal map's Z origin. A grade of 100 represents a 10% climb. For a route heading given as a unit vector in map meters, multiply each grade by its matching heading component and add them to get the directional grade. Surface entries preserve the SDK physical surface name, collision source, material asset, and friction values where available.

An unsampled cell means the vehicle collision trace found no blocking surface. The scan skips invisible collision volumes and instanced foliage. It can still hit roads, bridges, roofs, and other solid geometry. Water that only overlaps vehicles may appear as the riverbed below. Narrow features can fall between samples.

`materialSource` records how the physical material was resolved. A trace result or a collision override identifies the material directly. A mesh material or landscape default is a fallback. For Al Basrah, Belaya Pass, Fallujah, Fool's Road, Goose Bay, Gorodok, Harju, Kamdesh Highlands, and Kohat Toi, `landscape-layer` records materials from the dominant eligible paint layer sampled at each cell center. An unknown surface still carries elevation and grade when its collision was sampled.

Each map's terrain bundle stores its samples as gzip-compressed binary records. Each little-endian record stores a signed 16-bit elevation, two signed 32-bit grades, and an unsigned 16-bit surface index. Elevation `-32768` marks an unsampled cell, and grade `-2147483648` marks a missing grade. The planner loads the bundle for the selected map, including when opened directly from disk in a current browser.

## Vehicle collision data

All 25 maps with a calibrated SDK gameplay layer include a collision grid sampled at roughly 1 m spacing, the default for new exports. Use `-SpacingMeters 4` for smaller files and faster exports.

```powershell
.\tools\export-collision.ps1 -Map 'Logar Valley'
.\tools\export-all-collisions.ps1
```

The exporter loads gameplay geometry and traces the SDK's `Vehicle` collision profile. A downward trace finds landscape or a road or bridge surface. A box probe above that surface records blockers inside each grid cell, including small walls that a terrain sample can miss. Both traces ignore layer-specific team staging and main-base protection actors. Physical obstacles inside those zones still count. Rows in `maps/<map>/collision.js` use `#` for a blocker, `.` for no hit, and `?` when no support surface could be identified. The grid also stores the support elevation in decimeters for slope-aware routing and timing.

On Anvil, an additional ground-level overlap check records vehicle-blocking rock meshes that the standard probe can miss. The exporter applies it to the base grid and to each sampled floor.

The planner highlights blocked ground links and withholds ground-vehicle ETAs for paths through them. Auto-routing avoids detected blockers. Missing collision data and unsampled cells are reported separately. The static grid stores one support height per cell alongside optional stacked-surface records. Objects that appear during a match can change clearance.

Route validation and auto-routing approximate the vehicle footprint as a circle whose diameter is the SDK-configured width. The planner checks that footprint against solid obstacles along the route. It uses the selected configuration's width when available and the widest known configuration otherwise. Vehicles with no width data use the centerline.

When Harju is exported at coarser spacing, the exporter includes a 1 m detail grid for the bridge and approaches. The collision overlay and vehicle routing use these finer samples for the deck, handrails, and water around the crossing.

### Stacked driving surfaces

At 1 m spacing, the collision exporter searches each calibrated map for stacked driving surfaces in the bounds of recognized road, bridge, and tunnel-floor components. It also scans both Harju bridge crossings and Al Basrah's pipeline area. Use **Map surface** to show the upper or lower terrain, elevation, and collision overlays where the exporter finds separate floors. New nodes use the displayed level where both are present. Select an existing node and use **Node surface** to change its level.

The dense grid still provides the usual single-surface cells. Sparse `surfaceLayers.cells` entries use flattened cell offsets and store floors in ascending elevation order. Each floor stores elevation in decimeters, two slope components per thousand, a material index, clearance in centimeters, and water depth in centimeters. Zero clearance represents a solid obstruction at the foot of the probe. A null clearance means the upward probe was clear through 12 m. The collision overlay uses the standard 2.45 m clearance probe threshold. Routing uses the vehicle's SDK height where available and uses 2.45 m otherwise.

Routing matches geometrically continuous surfaces in adjacent cells. Stacked floors in the same cell have separate route states. Vehicles can change floors by following a continuous approach such as a ramp. Water and clearance checks apply to the floor on the route.

On Belaya Pass, the exporter checks the open lanes on the rail bridge and the nearby wooden bridge with aligned clearance sweeps and short support probes. These probes keep the driving surfaces continuous across seams in the meshes.

Use `-Layers` to refresh the stacked-surface records in an existing 1 m collision bundle. To limit that refresh to a specific region, supply its left, top, right, and bottom offsets in meters from the minimap's upper left. The refresh replaces the bundle's stacked-surface records.

```powershell
.\tools\export-collision.ps1 -Map Harju -Layers
.\tools\export-collision.ps1 -Map Harju -Layers -LayerBoundsMeters 2392,1528,2540,1652
```

The deep-water mask uses the SDK water collision channel and compares each water surface with the sampled ground or bridge deck. On Belaya Pass, the exporter also measures water from the detailed river spline surface. Non-amphibious ground routes avoid water at least 1.5 m deep and water where the scan found no support. They can cross shallower water when the collision grid shows clear ground. When a depth scan is unavailable, the planner uses the terrain scan's Water classification as a fallback. Manual links through blocked water hide the route line and ETA.

The wading grid stores SDK water depth above sampled ground or a bridge deck in centimeters, starting at 10 cm. The speed overlay and route estimates use each wheeled vehicle's SDK wheel diameter as the estimated tire height, using the smallest diameter when wheel sizes differ. Wheeled vehicles can use up to second gear in water up to tire height and first gear above it. The gear ratio and RPM limit give an estimated speed cap, and any lower terrain speed still applies. Vehicles without a full driving model use their available SDK wheel and gear data. Unlinked TAPV M2, BTR-80, and open-door M1151 entries use their matching SDK chassis for wading. For the CTM131 Transport QJY88, the first-gear estimate is capped at the observed 14 km/h from the Al Basrah ford. Tracked vehicles and tiles without measured depth use the 14 km/h wading estimate. Auto-routing uses the same limits when comparing a ford with a land detour.

The vehicle catalog checks each ground variant for SDK flotation and a water thruster. Amphibious variants can route across mapped water, including cells without a sampled bed. Auto-routing checks mapped obstacles and uses the sampled grade or nearby bank slope to estimate shore access.

The planner estimates cruising speed by balancing SDK thruster force against straight-line drag at full configured depth damping in calm water. The calculation uses a 60 Hz reference step. A vehicle with no configured drag area uses its SDK width times height as an estimate. The app displays the water speed and uses it automatically for route choice and water ETA, while the ground model handles each land stretch. Vehicles without usable SDK inputs default to 10 km/h.

Regenerate the mask after re-exporting a map's collision grid.

```powershell
.\tools\export-collision.ps1 -Map 'Black Coast' -Water
```

To export the placed colliders directly, run the same command with `-ColliderObjects`.

```powershell
.\tools\export-collision.ps1 -Map 'Logar Valley' -ColliderObjects
```

This writes `maps/<map>/colliders.ndjson.gz`, with one record per loaded collision-enabled component and mesh records for shapes exposed by Unreal. The component records include world bounds, collision profile, vehicle response, and transforms for placed instances. Mesh records identify whether the extracted shape is simple or complex collision. Mesh-local geometry uses the associated transform. World geometry already includes that transform. Landscape heightfields and other components without an exported mesh have an explicit geometry status. This archive is for inspecting the SDK data. The planner uses `collision.js` for route checks.

## Debug collision editor

Run `node tools/build-debug.js` and open the generated `debug.html`. The release entry point is `index.html`.

1. Choose a map and click **Edit collision** to show its collision overlay.
2. Choose **Add blocker** or **Remove blocker**, then click a cell or drag a rectangle. With the map focused, use the arrow keys and press Enter or Space to edit the cell under the keyboard cursor. Use **Map surface** to target the upper or lower floor where stacked samples exist.
3. Check the updated overlay and route estimates. Click **Undo collision edit** to reverse the last operation. Run **Auto-route link** again to search for a new path using the edits.
4. Click **Download collision.js** before switching maps or closing the page. To keep the edits, replace `maps/<map>/collision.js` with the downloaded file.

Edits apply to sampled obstacles and clearance. The editor preserves the water data and leaves unsampled cells alone.

## How the estimate works

The displayed distance is horizontal map distance. The displayed average speed divides that distance by the estimated time.

Each node shows the elapsed travel time for every selected vehicle along its own path from node 1, which starts at 0 seconds. The sidebar compares travel time and distance to the selected node. Speed carries through intermediate nodes, and terrain beyond a node is outside that node's estimate. Each time is rounded for display.

The driving estimate starts at rest, accelerates at full throttle through the forward gears, and cruises if there is enough distance. The vehicle passes every node at the fastest speed the model allows, including the destination. The estimate uses the variant's engine torque curve, gearing, shift time, mass, wheel or sprocket radius, and brake torque. The gearing limit sets the speed target on firm, flat ground.

The terrain model samples short segments along the route. It projects the SDK slope onto the direction of travel and uses nearby elevation samples when the slope is unavailable. For profiles with SDK slope settings, uphill assist adds acceleration and fades with speed and incline. Downhill gravity adds acceleration while the SDK braking factor applies a speed-dependent opposing force. The descent speed target also accounts for the speed the modeled driving force can sustain. The app's terrain pace rule raises the target by 12.5% on a 10% descent relative to the same surface on flat ground. Surface type adjusts the speed target, with larger pace reductions on soft ground for wheeled vehicles. The model carries speed between segments and allows braking distance before a lower speed limit.

Auto-routing searches the collision grid where available and uses the terrain grid for surface pace. It minimizes estimated cruising time while checking the vehicle's water capability, collision cells, and a 45% grade limit. The finer grid lets it follow openings the terrain grid misses. On maps without a collision grid, the search uses the terrain grid. If a direct link is passable, the planner compares it with the grid route using the vehicle timing model.

The grip limit models acceleration and braking using the SDK project gravity of 9.8 m/s² times the SDK vehicle friction multiplier times the SDK ground material friction. Wheeled profiles use the mean of their wheel multipliers. Profiles without a usable multiplier fall back to 0.55, and absent or unusable ground friction uses 1. The slope force calculation uses map grade as the vehicle pitch and assumes full contact. Surface pace, baseline uphill acceleration, service braking on grades, and drivetrain efficiency remain model assumptions. Gaps without usable grade data use level ground. The app reports sampled and classified portions of the route. Obstacle clearance, water crossings, and turning speed require separate checks.

Ground vehicles without a physics profile use their editable average speed with surface and grade adjustments. Helicopters and boats use their editable average route speed.
