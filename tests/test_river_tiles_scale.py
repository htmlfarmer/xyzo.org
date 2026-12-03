"""The FAO static pyramid's LINE THICKNESS variants.

The map offers 1x / 2x / 3x / 5x on the FAO river layer, and below z5
the lines are DRAWN INTO A PNG by this script — so a thicker picture is
a different FILE, and the file has to actually be thicker.

Two things are gated here, both of which fail SILENTLY in production:

1. **THE SCALE MUST APPLY TO THE PUBLISHED INTEGER.** PIL's
   draw.line(width=...) wants an integer in the supersampled space, and
   the published build already rounded once (the finest class in the
   table is 0.35, drawn at round(0.35 * 2) = 1). Scaling the number in
   the TABLE instead asks for round(0.35 * 2 * 2) = 1 — the same
   integer — so the "2x" tile comes out pixel-identical to the 1x one
   for that class: the reader picks 2x, nothing moves, nothing errors.

2. **THE SCALE MUST PICK ITS OWN DIRECTORY.** A tile that exists is
   skipped, so a variant written over the base pyramid would keep every
   base tile it found and fill in only the rest — a pyramid mixing two
   thicknesses with nothing saying which is which.

The network here is one hand-built reach: no data files, no five-minute
load, and the expected ink is worked out on paper (a stroke's area is
length x width, and the length is fixed by the geometry).
"""
import io
import os
import sys

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(
    os.path.abspath(__file__))), "scripts"))
import river_tiles_build as b  # noqa: E402


def tiny_network(cls=0, smooth=0):
    """One reach over the Indian Ocean.

    Class 0 is "great rivers" (white, 1.25 px in the table), class 4 is
    "intermittent" (amber, 0.45 px, dashed).
    """
    net = b.Network()
    net.coords = np.array([[10.0, 10.0], [20.0, 10.0]], dtype=np.float64)
    net.starts = np.array([0], dtype=np.int64)
    net.counts = np.array([2], dtype=np.int32)
    net.ord_flow = np.array([1], dtype=np.int16)
    net.smooth = np.array([smooth], dtype=np.int8)
    net.dis = np.array([500.0], dtype=np.float32)
    net.cls = np.array([cls], dtype=np.int8)
    net.cell = 5.0
    # The index cells the reach sits in: lon 10-20 -> gx 2..4, lat 10 ->
    # gy 2. in_box() only ever looks up cells the TILE's box covers.
    net.cells = {(gx, 2): np.array([0], dtype=np.int64)
                 for gx in (2, 3, 4)}
    net.reach_min = np.array([[10.0, 10.0]])
    net.reach_max = np.array([[20.0, 10.0]])
    return net


# z2, x=2, y=1: lon 0..90, lat ~0..41 — the reach is inside it.
TILE = (2, 2, 1)


def ink(net, scale, level="major"):
    """Total alpha in the tile — proportional to the strokes' width."""
    png = b.draw_tile(net, TILE[0], TILE[1], TILE[2], level, scale)
    im = Image.open(io.BytesIO(png)).convert("RGBA")
    return float(np.asarray(im)[:, :, 3].sum())


def test_a_scaled_tile_is_actually_thicker():
    # TWO CLASSES, because they fail in OPPOSITE directions if the scale
    # is applied to the number in the table instead of to the integer
    # the published build drew with:
    #
    #   great (1.25 px) -> the bug asks for round(1.25*2*2) = 5 where
    #                      the truth is 2*2 = 4: TOO THICK.
    #   fine  (0.35 px) -> the bug asks for round(0.35*2*2) = 1 where
    #                      the truth is 1*2 = 2: PIXEL-IDENTICAL to the
    #                      1x tile, so the control would do nothing.
    #
    # The lower bound catches the second, the upper bound the first.
    # The ratio is measured on the PUBLISHED 512 px tile, which is what
    # the reader sees: LANCZOS costs the sub-pixel 1x line a little ink,
    # so the honest window is 0.75x..1.05x of the asked-for multiple.
    for cls in (0, 3):
        net = tiny_network(cls=cls)
        base = ink(net, 1)
        assert base > 0, "the fixture drew nothing — the gate proves nothing"
        for scale in (2, 3, 5):
            ratio = ink(net, scale) / base
            assert scale * 0.75 <= ratio <= scale * 1.05, (
                f"class {cls} at scale {scale}: ink ratio {ratio:.3f} — "
                f"the tile is not ~{scale}x as thick"
            )


def test_the_dashed_class_thickens_too():
    # The intermittent class is 0.45 px and DASHED, and its dash has to
    # grow with the stroke or a 5x river is beads on a wire. Its ink is
    # not a clean multiple (a longer dash covers a different fraction of
    # a fixed-length reach), so the gate is "clearly thicker, and never
    # wildly thicker".
    net = tiny_network(cls=4, smooth=1)
    base = ink(net, 1)
    assert base > 0, "the fixture drew nothing"
    for scale in (2, 3, 5):
        ratio = ink(net, scale) / base
        assert scale * 0.75 <= ratio <= scale * 1.75, (
            f"scale {scale}: dashed ink ratio {ratio:.3f}"
        )


def test_scale_one_is_the_published_rendering():
    # The image is still the 512 px tile of the published build: a scale
    # that quietly supersampled harder would cost 4x the build time and
    # change what scale 1 means.
    png = b.draw_tile(tiny_network(), TILE[0], TILE[1], TILE[2], "major", 1)
    im = Image.open(io.BytesIO(png))
    assert im.size == (b.TILE_PX, b.TILE_PX)


def test_a_scale_cannot_write_over_the_published_pyramid():
    # The directory IS the scale: a tile that exists is skipped, so a
    # variant rendered into the base pyramid would leave every base tile
    # in place and fill in only the gaps.
    assert b.out_dir_for(1) == b.OUT_DIR
    for scale in (2, 3, 5):
        root = b.out_dir_for(scale)
        assert root != b.OUT_DIR, f"scale {scale} shares the base pyramid"
        assert root == os.path.join(b.OUT_DIR, f"w{scale:g}")
    # An explicit --out is the BASE the same rule applies under, so a
    # staging run keeps the published layout (scale 1 at its root, a
    # variant in w<N>/ beneath it).
    assert b.out_dir_for(1, "/tmp/staging") == "/tmp/staging"
    assert b.out_dir_for(2, "/tmp/staging") == "/tmp/staging/w2"


def test_pending_skips_what_is_there_and_never_mixes_scales(tmp_path):
    levels = ["major"]
    roots = {1: str(tmp_path / "base"), 2: str(tmp_path / "w2")}
    # One tile already built at scale 1 only.
    done = os.path.join(roots[1], "major", "0", "0", "0.png")
    os.makedirs(os.path.dirname(done), exist_ok=True)
    with open(done, "wb") as fh:
        fh.write(b"x")

    tasks = b.pending([1, 2], roots, levels, zoom_max=1)
    paths = [(s, os.path.join(r, lv, str(z), str(x), f"{y}.png"))
             for (s, r, lv, z, x, y) in tasks]

    # The built tile is not asked for again...
    assert (1, done) not in paths
    # ...and its scale-2 twin IS (the variant pyramid is empty).
    assert (2, os.path.join(roots[2], "major", "0", "0", "0.png")) in paths
    # Every task writes into the directory its OWN scale owns.
    for scale, path in paths:
        assert path.startswith(roots[scale] + os.sep), (
            f"scale {scale} would write into {path}"
        )
