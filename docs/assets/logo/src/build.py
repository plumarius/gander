"""Builds the SVG files of the logo.

usage: build.py OUTFIT.ttf OUTDIR    (needs fonttools)
"""
import sys

from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

import mark

NAME = "gander"
SLOGAN = "Take a proper gander."
GRAY = "#6B7789"
GRAY_ON_DARK = "#A3ABB8"


def text(font_path, weight, words, size, tracking):
    """The path of the words with their baseline at y=0, and where its ink starts and ends."""
    font = instantiateVariableFont(TTFont(font_path), {"wght": weight})
    glyphs, names, scale = font.getGlyphSet(), font.getBestCmap(), size / font["head"].unitsPerEm
    pen, x = SVGPathPen(glyphs, lambda n: f"{n:.1f}"), 0.0
    for i, letter in enumerate(words):
        name = names[ord(letter)]
        glyphs[name].draw(TransformPen(pen, (scale, 0, 0, -scale, x, 0)))
        bearing = font["hmtx"][name][1] * scale
        if i == 0:
            start = bearing
        if letter != " ":
            box = font["glyf"][name]
            end = x + box.xMax * scale
        x += glyphs[name].width * scale + tracking * size
    return pen.getCommands(), start, end


def place(fill, d, x, y):
    return f'<path fill="{fill}" transform="translate({x:.1f} {y:.1f})" d="{d}"/>'


def write(file, width, height, body, background=None):
    fill = f'<rect width="{width}" height="{height}" fill="{background}"/>' if background else ""
    with open(file, "w") as out:
        out.write(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}" width="{width}" height="{height}">{fill}{body}</svg>\n')


def scaled(body, x, y, scale):
    return f'<g transform="translate({x:.1f} {y:.1f}) scale({scale:.5f})">{body}</g>'


def main(font, folder):
    name, name_start, name_end = text(font, 700, NAME, 185, 0)
    slogan, slogan_start, slogan_end = text(font, 400, SLOGAN, 46, 0.01)
    left, top, right, bottom = mark.BOX
    width, height = right - left, bottom - top

    def goose(line, x, y, scale):
        return scaled(mark.goose(line), x - left * scale, y - top * scale, scale)

    margin = 100
    write(f"{folder}/gander-mark.svg", width + 2 * margin, height + 2 * margin, goose(mark.NAVY, margin, margin, 1))
    write(f"{folder}/gander-mark-dark.svg", width + 2 * margin, height + 2 * margin, goose(mark.CREAM, margin, margin, 1))

    head_left, head_top, side = mark.HEAD
    head = scaled(mark.goose(mark.CREAM), -head_left, -head_top, 1)
    write(f"{folder}/gander-icon.svg", side, side, head, mark.NAVY)

    # The goose, and the name and the slogan under it. No background.
    page, scale = 640, 500 / width
    def logo(line, gray):
        return (goose(line, (page - 500) / 2, 20, scale)
                + place(line, name, (page - name_start - name_end) / 2, 690)
                + place(gray, slogan, (page - slogan_start - slogan_end) / 2, 795))
    write(f"{folder}/gander-logo.svg", page, 830, logo(mark.NAVY, GRAY))
    write(f"{folder}/gander-logo-dark.svg", page, 830, logo(mark.CREAM, GRAY_ON_DARK))

    # The preview of links on GitHub.
    write(f"{folder}/gander-social.svg", 1280, 640,
          goose(mark.NAVY, 85, 80, 480 / height)
          + scaled(place(mark.NAVY, name, -name_start, 0) + place(GRAY, slogan, 4 - slogan_start, 90), 640, 345, 0.9), mark.CREAM)


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
