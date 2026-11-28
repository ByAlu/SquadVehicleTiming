"""Sample an axis-aligned SDK landscape's original paint weights at terrain cell centers."""

from bisect import bisect_left
import math
import re
from struct import unpack_from


ROOT = re.compile(rb'   Begin Object Name="RootComponent0" ')
COMPONENT = re.compile(rb'   Begin Object Name="LandscapeComponent_\d+" ')
TEXTURE = re.compile(rb"""   Begin Object Name="(Weightmap_\d+)" ExportPath="/Script/Engine.Texture2D'([^']+)'""")
ALLOCATION = re.compile(rb"WeightmapLayerAllocations\(\d+\)=\(LayerInfo=\"[^']+'([^']+)'")
TEXTURE_REFERENCE = re.compile(rb"WeightmapTextures\((\d+)\)=\"[^']+'([^']+)'")
GEOMETRY = re.compile(rb"(SectionBase[XY]|ComponentSizeQuads|SubsectionSizeQuads|NumSubsections)=(\d+)")
TRANSFORM = re.compile(rb"(RelativeLocation|RelativeScale3D)=\(X=([^,]+),Y=([^,]+),")
CHANNELS = (2, 1, 0, 3)  # The layer indices are RGBA, while the source bytes are BGRA.


def read_landscape(stream):
    transform = {}
    components = []
    texture_sources = {}
    object_kind = None
    while line := stream.readline():
        if line.startswith(b"   Begin Object Name="):
            object_kind = None
            if ROOT.match(line):
                object_kind = "root"
            elif COMPONENT.match(line):
                object_kind = "component"
                component = {}
                layers = []
                textures = {}
            elif match := TEXTURE.match(line):
                texture_sources[match[1]] = match[2].decode()
        elif line.rstrip() == b"   End Object":
            if object_kind == "component":
                components.append((component, layers, textures))
            object_kind = None
        elif object_kind == "root":
            if match := TRANSFORM.match(line.lstrip()):
                transform[match[1]] = (float(match[2]), float(match[3]))
            elif line.lstrip().startswith(b"RelativeRotation="):
                raise ValueError("Landscape paint sampling requires an axis-aligned landscape.")
        elif object_kind == "component":
            fields = line.lstrip()
            if match := GEOMETRY.match(fields):
                component[match[1]] = int(match[2])
            elif match := ALLOCATION.match(fields):
                texture = re.search(rb"WeightmapTextureIndex=(\d+)", fields)
                channel = re.search(rb"WeightmapTextureChannel=(\d+)", fields)
                layers.append((match[1].decode(), int(texture[1]) if texture else 0,
                               CHANNELS[int(channel[1]) if channel else 0]))
            elif match := TEXTURE_REFERENCE.match(fields):
                textures[int(match[1])] = match[2]
    return transform, components, texture_sources


def read_dds(path, expected_size):
    with path.open("rb") as stream:
        header = stream.read(128)
        if len(header) != 128 or header[:4] != b"DDS ":
            raise ValueError("Invalid landscape weightmap DDS.")
        height, width = unpack_from("<2I", header, 12)
        if width != expected_size or height != expected_size:
            raise ValueError("Landscape weightmap dimensions do not match the component.")
        if header[84:88] == b"DX10":
            format_id, _, _, array_size, _ = unpack_from("<5I", stream.read(20))
            if array_size != 1 or format_id not in (28, 87):
                raise ValueError("Unexpected landscape weightmap DDS format.")
            rgba = format_id == 28
        else:
            masks = unpack_from("<5I", header, 88)
            if masks not in ((32, 0xFF0000, 0xFF00, 0xFF, 0xFF000000),
                             (32, 0xFF, 0xFF00, 0xFF0000, 0xFF000000)):
                raise ValueError("Unexpected landscape weightmap DDS channel masks.")
            rgba = masks[1] == 0xFF
        pixels = stream.read(width * height * 4)
    if len(pixels) != width * height * 4:
        raise ValueError("Incomplete landscape weightmap source.")
    if rgba:
        pixels = bytearray(pixels)
        pixels[0::4], pixels[2::4] = pixels[2::4], pixels[0::4]
    return pixels


def sample_axes(coordinates, base, last_vertex, subsection_size):
    first = bisect_left(coordinates, base)
    end = bisect_left(coordinates, base + last_vertex)
    indices = []
    for coordinate in coordinates[first:end]:
        local = coordinate - base
        vertex = math.floor(local)
        # Subsections store both sides of their shared edge as separate texels.
        texel = vertex + vertex // subsection_size
        indices.append((texel, local - vertex))
    return first, indices


def sample_materials(path, grid, resolve_layer, read_texture):
    """Sample the final weightmap textures referenced by the SDK's actor export."""
    columns, rows = grid["columns"], grid["rows"]
    samples = bytearray(columns * rows)
    physical_layers = {}
    with path.open("rb") as stream:
        transform, components, texture_sources = read_landscape(stream)
        origin_x, origin_y = transform[b"RelativeLocation"]
        scale_x, scale_y = transform[b"RelativeScale3D"]
        x_min, y_min = grid["topLeftWorldCm"]
        dx = grid["columnSpacingMeters"] * 100 / scale_x
        dy = grid["rowSpacingMeters"] * 100 / scale_y
        xs = [(x_min - origin_x) / scale_x + (column + 0.5) * dx for column in range(columns)]
        ys = [(y_min - origin_y) / scale_y + (row + 0.5) * dy for row in range(rows)]
        for component, layers, textures in components:
            size = component[b"ComponentSizeQuads"]
            subsection = component[b"SubsectionSizeQuads"]
            first_x, texels_x = sample_axes(xs, component.get(b"SectionBaseX", 0), size, subsection)
            first_y, texels_y = sample_axes(ys, component.get(b"SectionBaseY", 0), size, subsection)
            if not texels_x or not texels_y:
                continue
            weights = {}
            paint = []
            # The dedicated asphalt paint layer takes precedence over an equally weighted foliage mask.
            for layer, texture, channel in sorted(layers, key=lambda item: "_PhysMat_" not in item[0]):
                if layer not in physical_layers:
                    physical_layers[layer] = resolve_layer(layer)
                if physical_layers[layer] is None:
                    continue
                material_id, minimum = physical_layers[layer]
                if texture not in weights:
                    expected = size + component[b"NumSubsections"]
                    weights[texture] = read_texture(texture_sources[textures[texture]], expected)
                paint.append((weights[texture], channel, material_id, minimum))
            stride = (size + component[b"NumSubsections"]) * 4
            for row, (texel_y, fy) in enumerate(texels_y, first_y):
                base = row * columns + first_x
                for column, (texel_x, fx) in enumerate(texels_x):
                    offset = texel_y * stride + texel_x * 4
                    best = 0
                    for pixels, channel, material_id, minimum in paint:
                        start = offset + channel
                        # Match the SDK paint lookup's bilinear interpolation.
                        top = pixels[start] * (1 - fx) + pixels[start + 4] * fx
                        bottom = pixels[start + stride] * (1 - fx) + pixels[start + stride + 4] * fx
                        weight = top * (1 - fy) + bottom * fy
                        if weight > best and weight >= minimum:
                            best = weight
                            samples[base + column] = material_id
    if not any(samples):
        raise ValueError("The landscape paint layers returned no physical material samples.")
    return samples
