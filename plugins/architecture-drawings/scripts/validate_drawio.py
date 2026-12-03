#!/usr/bin/env python3
"""Validate a .drawio architecture diagram against the house style, or look up AWS and Azure icons."""

from __future__ import annotations

import argparse
import json
import os
import re
import struct
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

ASAR_CANDIDATES = [
    "/Applications/draw.io.app/Contents/Resources/app.asar",
    os.path.expandvars(r"%LOCALAPPDATA%\Programs\draw.io\resources\app.asar"),
    r"C:\Program Files\draw.io\resources\app.asar",
    "/opt/drawio/resources/app.asar",
    "/usr/lib/drawio/resources/app.asar",
]
WEBAPP = "drawio/src/main/webapp"
SIDEBAR = f"{WEBAPP}/js/diagramly/sidebar"
AWS_ICON = re.compile(r"(?:resIcon|grIcon)=mxgraph\.aws4\.([a-z0-9_]+)")
AZURE_ICON = re.compile(r"image=(img/lib/azure2/[^;]+\.svg)")
AZURE_BLUE_BOX = re.compile(r"fillColor=#0078D4", re.IGNORECASE)
AZURE_ICON_SIZE = 64
CORNER_ICON_MAX = 36
LABEL_LINE_HEIGHT = 14
ZONE_TITLE_BAND = 30
FIND_LIMIT = 12


def style_map(style: str) -> dict[str, str]:
    out = {}
    for part in style.split(";"):
        if "=" in part:
            key, value = part.split("=", 1)
            out[key] = value
    return out


class Asar:
    # Reads files straight out of draw.io's Electron archive, so no npm tooling is needed
    def __init__(self, path: str):
        self.path = path
        with open(path, "rb") as fh:
            head = fh.read(16)
            header_size = struct.unpack("<I", head[4:8])[0]
            json_len = struct.unpack("<I", head[12:16])[0]
            self.header = json.loads(fh.read(json_len))
        self.base = 8 + header_size

    def node(self, rel: str) -> dict | None:
        node = self.header
        for part in rel.strip("/").split("/"):
            files = node.get("files")
            if not files or part not in files:
                return None
            node = files[part]
        return node

    def read(self, rel: str) -> bytes:
        node = self.node(rel)
        if node is None or "offset" not in node:
            raise FileNotFoundError(rel)
        with open(self.path, "rb") as fh:
            fh.seek(self.base + int(node["offset"]))
            return fh.read(node["size"])


def find_asar(explicit: str | None) -> Asar | None:
    for candidate in [explicit, os.environ.get("DRAWIO_ASAR"), *ASAR_CANDIDATES]:
        if candidate and Path(candidate).is_file():
            return Asar(candidate)
    return None


def aws4_names(asar: Asar) -> set[str]:
    data = asar.read(f"{WEBAPP}/stencils/aws4.xml")
    names = re.findall(rb'<shape[^>]*name="([^"]+)"', data)
    return {n.decode().lower().replace(" ", "_") for n in names}


def aws4_catalogue(asar: Asar) -> dict[str, tuple[str, str | None, str]]:
    # The AWS4 sidebar groups icons by family; each group's style variable carries the official fill colour
    text = asar.read(f"{SIDEBAR}/Sidebar-AWS4.js").decode("utf-8", "replace")
    variables = [(m.start(), m.group(1), m.group(2)) for m in re.finditer(r"var (\w+) = ([^\n]*)", text)]
    entry = re.compile(
        r"createVertexTemplateEntry\((\w+)\s*\+\s*'(resourceIcon;resIcon='\s*\+\s*gn\s*\+\s*'\.)?([a-z0-9_]+);[^']*',"
        r"\s*[^,]+,\s*[^,]+,\s*'[^']*',\s*'([^']+)'",
        re.DOTALL,
    )
    out: dict[str, tuple[str, str | None, str]] = {}
    for m in entry.finditer(text):
        value = ""
        for pos, name, val in variables:
            if pos > m.start():
                break
            if name == m.group(1):
                value = val
        if "mxgraph.aws4." not in value:
            continue
        fill = re.search(r"fillColor=(#[0-9A-Fa-f]{6})", value)
        kind = "service" if m.group(2) else "resource"
        out.setdefault(m.group(3), (m.group(4), fill.group(1).upper() if fill else None, kind))
    return out


def azure_paths(asar: Asar) -> list[str]:
    paths: list[str] = []

    def walk(node: dict, prefix: str) -> None:
        for name, child in node.get("files", {}).items():
            rel = f"{prefix}/{name}"
            if "files" in child:
                walk(child, rel)
            elif name.endswith(".svg"):
                paths.append(rel)

    lib = asar.node(f"{WEBAPP}/img/lib/azure2")
    if lib is not None:
        walk(lib, "img/lib/azure2")
    return sorted(paths)


def azure_names(asar: Asar) -> dict[str, str]:
    # Maps each Azure icon path to the display name the draw.io sidebar shows for it
    text = asar.read(f"{SIDEBAR}/Sidebar-Azure2.js").decode("utf-8", "replace")
    folders = dict(re.findall(r"this\.addAzure2(\w+)Palette\(gn, r, sb, s \+ '([^']+)/'\)", text))
    starts = [(m.start(), m.group(1)) for m in re.finditer(r"Sidebar\.prototype\.addAzure2(\w+)Palette = function", text)]
    out: dict[str, str] = {}
    for i, (pos, palette) in enumerate(starts):
        folder = folders.get(palette)
        if not folder:
            continue
        end = starts[i + 1][0] if i + 1 < len(starts) else len(text)
        for m in re.finditer(r"createVertexTemplateEntry\(s \+ '([^']+\.svg);',\s*[^,]+,\s*[^,]+,\s*'[^']*',\s*'([^']+)'", text[pos:end], re.DOTALL):
            out[f"img/lib/azure2/{folder}/{m.group(1)}"] = m.group(2)
    return out


def svg_dims(asar: Asar, rel: str) -> tuple[float, float] | None:
    tag = re.search(rb"<svg\b[^>]*>", asar.read(f"{WEBAPP}/{rel}"), re.DOTALL)
    if not tag:
        return None
    width = re.search(rb'\swidth="([\d.]+)', tag.group(0))
    height = re.search(rb'\sheight="([\d.]+)', tag.group(0))
    if width and height:
        return float(width.group(1)), float(height.group(1))
    box = re.search(rb'viewBox="[\d.\-]+\s+[\d.\-]+\s+([\d.]+)\s+([\d.]+)"', tag.group(0))
    return (float(box.group(1)), float(box.group(2))) if box else None


def svg_size(asar: Asar, rel: str, longest: int = AZURE_ICON_SIZE) -> str:
    # Scales the SVG's own aspect ratio so its longest side matches the house icon size
    dims = svg_dims(asar, rel)
    if not dims or max(dims) <= 0:
        return "?"
    scale = longest / max(dims)
    return f"width={round(dims[0] * scale)} height={round(dims[1] * scale)}"


def tokens(text: str) -> list[str]:
    return [t for t in re.split(r"[^a-z0-9]+", text.lower()) if t]


def match_score(term: str, *names: str) -> int | None:
    # 0 exact, 1 whole words, 2 word prefixes, 3 anywhere; lower is better
    want = tokens(term)
    if not want:
        return None
    best = None
    for name in names:
        have = tokens(name)
        if not have:
            continue
        if have == want:
            score = 0
        elif all(w in have for w in want):
            score = 1
        elif all(any(h.startswith(w) for h in have) for w in want):
            score = 2
        elif "".join(want) in "".join(have):
            score = 3
        else:
            continue
        best = score if best is None else min(best, score)
    return best


def ranked(hits: list[tuple[int, str]], keep_weak: bool) -> list[tuple[int, str]]:
    # Mid-word matches (e.g. "ecr" inside "secrets") only show when neither cloud has anything better
    hits.sort()
    return hits if keep_weak else [h for h in hits if h[0] < 3]


def find(asar: Asar, terms: list[str]) -> None:
    # Search both icon sets so icon names are looked up, never guessed
    stencils = aws4_names(asar)
    meta = aws4_catalogue(asar)
    az_names = azure_names(asar)
    az_paths = azure_paths(asar)
    by_hash: dict[str, list[str]] = {}
    for rel in az_paths:
        digest = (asar.node(f"{WEBAPP}/{rel}") or {}).get("integrity", {}).get("hash", rel)
        by_hash.setdefault(digest, []).append(rel)

    for term in terms:
        print(f"== {term}")
        aws_hits = []
        for name in stencils:
            display = meta.get(name, ("", None, ""))[0]
            score = match_score(term, name, display)
            if score is not None:
                aws_hits.append((score, name))
        az_hits = []
        for rel in az_paths:
            stem = rel.rsplit("/", 1)[-1][:-4]
            score = match_score(term, stem, az_names.get(rel, ""))
            if score is not None:
                az_hits.append((score, rel))
        keep_weak = not any(score < 3 for score, _ in aws_hits + az_hits)
        aws_hits = ranked(aws_hits, keep_weak)
        az_hits = ranked(az_hits, keep_weak)
        for _, name in aws_hits[:FIND_LIMIT]:
            display, fill, kind = meta.get(name, ("", None, "stencil only"))
            attr = "grIcon" if name.startswith("group_") else "resIcon"
            colour = f"fillColor={fill}" if fill else "fillColor=?"
            label = f'"{display}" ' if display else ""
            print(f"  AWS   {attr}=mxgraph.aws4.{name:<34} {colour:<18} {label}[{kind}]")
        if len(aws_hits) > FIND_LIMIT:
            print(f"  AWS   (+{len(aws_hits) - FIND_LIMIT} more, narrow the term)")

        seen: set[str] = set()
        shown = 0
        for _, rel in az_hits:
            if rel in seen or shown >= FIND_LIMIT:
                continue
            digest = (asar.node(f"{WEBAPP}/{rel}") or {}).get("integrity", {}).get("hash", rel)
            twins = [p for p in by_hash.get(digest, [rel]) if p != rel]
            seen.update(twins)
            display = az_names.get(rel, "")
            label = f'"{display}" ' if display else ""
            also = f"(identical: {', '.join(t.split('/')[-2] + '/' for t in twins)})" if twins else ""
            print(f"  Azure image={rel:<62} {svg_size(asar, rel):<20} {label}{also}")
            shown += 1
        remaining = len([h for h in az_hits if h[1] not in seen]) - shown
        if remaining > 0:
            print(f"  Azure (+{remaining} more, narrow the term)")
        if not aws_hits and not az_hits:
            print("  no match; try the service's full name or a shorter word")


def absolute_box(cell_id: str, cells: dict[str, ET.Element]) -> tuple[float, float, float, float] | None:
    cell = cells[cell_id]
    geo = cell.find("mxGeometry")
    if geo is None or cell.get("vertex") != "1":
        return None
    x = float(geo.get("x", 0))
    y = float(geo.get("y", 0))
    w = float(geo.get("width", 0))
    h = float(geo.get("height", 0))
    parent = cell.get("parent")
    # Children of containers are positioned relative to their parent
    while parent in cells and cells[parent].get("vertex") == "1":
        pgeo = cells[parent].find("mxGeometry")
        if pgeo is not None:
            x += float(pgeo.get("x", 0))
            y += float(pgeo.get("y", 0))
        parent = cells[parent].get("parent")
    return x, y, w, h


def overlaps(a, b) -> bool:
    ax, ay, aw, ah = a
    bx, by, bw, bh = b
    return ax < bx + bw and bx < ax + aw and ay < by + bh and by < ay + ah


def inside(inner, outer) -> bool:
    ix, iy, iw, ih = inner
    ox, oy, ow, oh = outer
    return ix >= ox and iy >= oy and ix + iw <= ox + ow and iy + ih <= oy + oh


def is_zone(style: str) -> bool:
    smap = style_map(style)
    return (
        smap.get("shape") == "mxgraph.aws4.group"
        or smap.get("container") == "1"
        or (smap.get("dashed") == "1" and smap.get("fillColor") == "none" and not style.startswith("text;"))
    )


def label_lines(value: str) -> int:
    if not value.strip():
        return 0
    return len(re.split(r"<br\s*/?>|\n", value, flags=re.IGNORECASE))


def ancestors(cell_id: str, cells: dict[str, ET.Element]) -> set[str]:
    out, parent = set(), cells[cell_id].get("parent")
    while parent in cells:
        out.add(parent)
        parent = cells[parent].get("parent")
    return out


def validate(path: Path, asar: Asar | None) -> tuple[list[str], list[str]]:
    errors: list[str] = []
    warnings: list[str] = []

    try:
        tree = ET.parse(path)
    except ET.ParseError as exc:
        return [f"XML is not well-formed: {exc}"], warnings

    root = tree.getroot()
    if root.tag != "mxfile":
        errors.append(f"Root element is <{root.tag}>, expected <mxfile>")
    if root.get("host") != "Electron":
        warnings.append('House style uses <mxfile host="Electron">')
    diagrams = root.findall("diagram")
    if len(diagrams) != 1:
        warnings.append(f"House style is a single <diagram>, found {len(diagrams)}")
    for diagram in diagrams:
        if diagram.find("mxGraphModel") is None:
            errors.append(f"Diagram '{diagram.get('name')}' is compressed or empty; write uncompressed <mxGraphModel> XML")

    cells: dict[str, ET.Element] = {}
    for cell in root.iter("mxCell"):
        cid = cell.get("id")
        if not cid:
            errors.append("mxCell without an id")
            continue
        if cid in cells:
            errors.append(f"Duplicate cell id '{cid}'")
        cells[cid] = cell

    if "0" not in cells or "1" not in cells:
        errors.append("Missing the root cells id='0' and id='1' (layer parent='0')")

    for cid, cell in cells.items():
        parent = cell.get("parent")
        if cid != "0" and parent not in cells:
            errors.append(f"Cell '{cid}' has unknown parent '{parent}'")
        if cell.get("edge") == "1":
            for end in ("source", "target"):
                ref = cell.get(end)
                if ref is None:
                    warnings.append(f"Edge '{cid}' has no {end}; it will not move with the shapes")
                elif ref not in cells:
                    errors.append(f"Edge '{cid}' {end} '{ref}' does not exist")
        if cell.get("vertex") == "1" and cell.find("mxGeometry") is None:
            errors.append(f"Vertex '{cid}' has no mxGeometry")

    aws_known = None
    if asar is not None:
        try:
            aws_known = aws4_names(asar)
        except FileNotFoundError:
            warnings.append("aws4.xml not found in the draw.io bundle; AWS icon names not checked")

    boxes = {cid: absolute_box(cid, cells) for cid in cells}
    order = {cid: i for i, cid in enumerate(cells)}
    icons: list[str] = []
    corner_icons: list[str] = []
    zones: list[str] = []
    others: list[str] = []
    for cid, cell in cells.items():
        style = cell.get("style") or ""
        smap = style_map(style)
        for name in AWS_ICON.findall(style):
            if aws_known is not None and name not in aws_known:
                errors.append(f"Cell '{cid}': mxgraph.aws4.{name} is not an AWS4 stencil in this draw.io")
        for img in AZURE_ICON.findall(style):
            if asar is None:
                continue
            if asar.node(f"{WEBAPP}/{img}") is None:
                errors.append(f"Cell '{cid}': {img} is not bundled with this draw.io")
            elif boxes.get(cid):
                dims = svg_dims(asar, img)
                _, _, w, h = boxes[cid]
                if dims and dims[1] and h and abs((w / h) / (dims[0] / dims[1]) - 1) > 0.08:
                    warnings.append(f"Cell '{cid}': {w:g}x{h:g} distorts {img}; use {svg_size(asar, img)} (or the same ratio)")
        if cell.get("vertex") != "1" or not boxes.get(cid):
            continue
        if AZURE_BLUE_BOX.search(style) and "image=" not in style:
            warnings.append(f"Cell '{cid}' looks like an Azure component drawn as a blue box; use the official img/lib/azure2 icon")
        if smap.get("shape") == "mxgraph.aws4.resourceIcon" or "image=img/lib/" in style:
            _, _, w, h = boxes[cid]
            # Zone corner icons are small and unlabelled, mirroring an AWS group's grIcon
            is_corner = max(w, h) <= CORNER_ICON_MAX and not (cell.get("value") or "").strip()
            (corner_icons if is_corner else icons).append(cid)
        elif is_zone(style):
            zones.append(cid)
        elif cid not in ("0", "1"):
            others.append(cid)

    for i, a in enumerate(icons):
        for b in icons[i + 1:]:
            if overlaps(boxes[a], boxes[b]):
                errors.append(f"Icons '{a}' and '{b}' overlap")

    for icon in icons:
        x, y, w, h = boxes[icon]
        smap = style_map(cells[icon].get("style") or "")
        lines = label_lines(cells[icon].get("value") or "")
        below = smap.get("verticalLabelPosition", "bottom") == "bottom"
        label_box = (x - 20, y + h, w + 40, lines * LABEL_LINE_HEIGHT + 4) if below else (x - 20, y - lines * LABEL_LINE_HEIGHT - 4, w + 40, lines * LABEL_LINE_HEIGHT + 4)
        for other in others:
            if other in ancestors(icon, cells):
                continue
            # A box drawn earlier that wholly contains the icon is a tinted backdrop, not a collision
            backdrop = inside(boxes[icon], boxes[other]) and order[other] < order[icon]
            if overlaps(boxes[icon], boxes[other]) and not backdrop:
                warnings.append(f"'{other}' overlaps icon '{icon}'")
        holders = [z for z in zones if inside(boxes[icon], boxes[z])]
        if holders and lines:
            zone = min(holders, key=lambda z: boxes[z][2] * boxes[z][3])
            zx, zy, zw, zh = boxes[zone]
            lx, ly, lw, lh = label_box
            if ly + lh > zy + zh or ly < zy:
                warnings.append(f"Label of '{icon}' likely spills over the border of zone '{zone}'; enlarge the zone or move the icon")
        for zone in zones:
            if not (cells[zone].get("value") or "").strip():
                continue
            zx, zy, zw, zh = boxes[zone]
            if overlaps(boxes[icon], (zx, zy, zw, ZONE_TITLE_BAND)) and inside(boxes[icon], boxes[zone]):
                warnings.append(f"Icon '{icon}' sits on the title of zone '{zone}'")

    for cid, cell in cells.items():
        parent = cell.get("parent")
        if cell.get("vertex") == "1" and parent in cells and cells[parent].get("vertex") == "1" and boxes.get(cid) and boxes.get(parent):
            if not inside(boxes[cid], boxes[parent]):
                warnings.append(f"'{cid}' extends outside its container '{parent}'")

    edge_colours = {style_map(c.get("style") or "").get("strokeColor", "").upper() for c in cells.values() if c.get("edge") == "1"}
    edge_colours.discard("")
    legend = next((c for c in cells.values() if c.get("vertex") == "1" and "Flow:" in (c.get("value") or "")), None)
    if legend is None:
        warnings.append("No legend found (a panel whose text starts with 'Flow:')")
    else:
        text = (legend.get("value") or "").upper()
        for colour in sorted(edge_colours):
            if colour not in text:
                warnings.append(f"Edge colour {colour} is not explained in the legend")

    model = root.find(".//mxGraphModel")
    extent = [b for b in boxes.values() if b]
    if model is not None and extent and model.get("pageWidth") and model.get("pageHeight"):
        right = max(x + w for x, y, w, h in extent)
        bottom = max(y + h for x, y, w, h in extent)
        if right > float(model.get("pageWidth")) or bottom > float(model.get("pageHeight")):
            warnings.append(f"Drawing ({right:g}x{bottom:g}) is larger than the page ({model.get('pageWidth')}x{model.get('pageHeight')}); raise pageWidth/pageHeight")

    if asar is None:
        warnings.append("draw.io app not found (set DRAWIO_ASAR or --asar); icon names not checked")

    edges = sum(1 for c in cells.values() if c.get("edge") == "1")
    vertices = sum(1 for c in cells.values() if c.get("vertex") == "1")
    print(f"{path.name}: {vertices} vertices, {edges} edges, {len(icons)} icons, {len(corner_icons)} zone corner icons")
    return errors, warnings


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("files", nargs="*", type=Path)
    parser.add_argument("--asar", help="Path to draw.io's app.asar (auto-detected by default)")
    parser.add_argument("--find", nargs="+", metavar="TERM", help="Search AWS4 and Azure icons by name or display name instead of validating")
    args = parser.parse_args()

    asar = find_asar(args.asar)
    if args.find:
        if asar is None:
            print("draw.io app not found (set DRAWIO_ASAR or --asar)")
            return 1
        find(asar, args.find)
        return 0
    if not args.files:
        parser.error("give at least one .drawio file, or --find TERM")
    failed = False
    for path in args.files:
        errors, warnings = validate(path, asar)
        for w in warnings:
            print(f"  WARN  {w}")
        for e in errors:
            print(f"  ERROR {e}")
        if errors:
            failed = True
    print("FAILED" if failed else "OK")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
