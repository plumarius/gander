# gander logo

A gander made of polygons, with the beams of light of a propaganda poster. The slogan is the joke: "propaganda" sounds like "proper gander",
and in British slang a gander is a look.

Slogan of the logo: **Take a proper gander.** The long one, for text:
**It's not propaganda, it's a proper gander at your binaries.**

## Which file to use

| File | Use it for |
|---|---|
| `gander-logo.svg` | Light pages: goose, name and slogan |
| `gander-logo-dark.svg` | Dark pages: the same with light text |
| `gander-mark.svg`, `gander-mark-dark.svg` | The goose alone, 64 px and larger, for light and dark pages |
| `gander-icon.svg` | The head alone, for small sizes |
| `gander-avatar-512.png` | Square avatars |
| `gander-social.png` | Link previews, 1280x640 |

## Colors

| Name | Hex | Where |
|---|---|---|
| Navy | `#1F3556` | Lines and name on light pages, background of the icon |
| Red | `#E63B49` | Shadows and one beam |
| Cream | `#F5EFDD` | Lines and name on dark pages, background of the link preview |
| Gray | `#6B7789` | Slogan on light pages |
| Gray on dark | `#A3ABB8` | Slogan on dark pages |

The background shows through the holes of the goose.

## Build it again

The font is [Outfit](https://github.com/Outfitio/Outfit-Fonts), with the SIL Open Font License: weight 700 for the
name and 400 for the slogan. The SVG files have the letters as shapes, so nobody needs the font to see them.
Change the scripts and not the SVG files. They need Python with `fonttools`, and `rsvg-convert` for the PNG files:

```sh
python src/build.py Outfit.ttf .
rsvg-convert -w 512 gander-icon.svg -o gander-avatar-512.png
rsvg-convert gander-social.svg -o gander-social.png
```
