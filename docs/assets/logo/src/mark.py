"""The goose of the logo, as polygons. It has two colors, and the background shows through its holes."""

RED = "#E63B49"
NAVY = "#1F3556"
CREAM = "#F5EFDD"

# What the goose takes: left, top, right, bottom.
BOX = (57, 66, 3148, 3093)
# The head alone, for small sizes: left, top, side.
HEAD = (380, 60, 1190)

SILHOUETTE = [
    (427, 570), (825, 317), (897, 194), (1297, 194), (1515, 672), (1353, 1333),  # beak, head and neck
    (2283, 66), (2850, 66), (1587, 1492), (2155, 1748), (3148, 1067), (3148, 1532),  # two beams, and the back
    (2490, 1900), (2898, 2085), (2688, 2129), (2985, 2268), (2035, 2690),  # tail
    (1941, 2953), (1872, 2860), (1780, 2728), (1617, 2642),  # the leg at the back
    (1392, 3093), (967, 3093), (1345, 2952), (1414, 2800), (1217, 2598),  # the leg at the front
    (350, 3093), (57, 3093), (775, 2120), (625, 1960), (1063, 737), (900, 632),  # the beam below, and the breast
]
HOLES = [
    [(940, 281), (1244, 281), (1308, 428), (1238, 637), (903, 546)],  # head
    [(1163, 870), (1163, 1745), (1663, 2555), (720, 1938)],  # breast
    [(1168, 1748), (1521, 1560), (2115, 1830), (1585, 2222)],  # wing
    [(2176, 2292), (2708, 2292), (2078, 2577)],  # tail
    [(889, 2248), (935, 2298), (440, 2775)],
]
REDS = [
    [(840, 402), (835, 540), (614, 526)],  # beak
    [(1308, 428), (1427, 684), (1163, 1745), (1163, 870), (1238, 690), (1238, 637)],  # neck
    [(2115, 1830), (2624, 2058), (1595, 2241), (1585, 2222)],  # wing
    [(1622, 2302), (2083, 2292), (1911, 2777)],  # thigh
    [(935, 2298), (1098, 2467), (250, 3093), (150, 3093), (440, 2775)],  # beam below
    [(3148, 66), (3148, 825), (2027, 1691), (1680, 1536)],  # beam above
    [(1872, 2860), (1941, 2953), (1901, 3093), (1510, 3093), (1841, 2950)],  # foot
]
EYE = "M1008,336 Q1062,332 1115,387 Q1080,425 1006,438 Z"


def points(polygons):
    return " ".join("M" + " L".join(f"{x},{y}" for x, y in p) + " Z" for p in polygons)


def goose(line):
    """The goose with lines of one color."""
    return (f'<path fill="{line}" fill-rule="evenodd" d="{points([SILHOUETTE, *HOLES])}"/>'
            f'<path fill="{line}" d="{EYE}"/><path fill="{RED}" d="{points(REDS)}"/>')
