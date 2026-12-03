"""Convert the CFF proof fonts (assets/fonts/local/*.otf) to TrueType outlines.
Chrome embeds CFF fonts in PDFs as Type 3 fonts, whose odd bounding boxes upset print
preflight checks (KDP margin/bleed errors); TrueType fonts embed as normal CID fonts.
Metrics are copied unchanged, so the layout does not move.
Usage: python3 build/otf2ttf.py assets/fonts/local/*.otf"""
import sys
from fontTools.ttLib import TTFont, newTable
from fontTools.pens.cu2quPen import Cu2QuPen
from fontTools.pens.ttGlyphPen import TTGlyphPen

for path in sys.argv[1:]:
    font = TTFont(path)
    gs = font.getGlyphSet()
    glyf = newTable('glyf'); glyf.glyphOrder = font.getGlyphOrder(); glyf.glyphs = {}
    for name in font.getGlyphOrder():
        pen = TTGlyphPen(gs)
        gs[name].draw(Cu2QuPen(pen, max_err=1.0, reverse_direction=True))
        glyf[name] = pen.glyph()
    font['loca'] = newTable('loca')
    font['glyf'] = glyf
    del font['CFF ']
    if 'VORG' in font: del font['VORG']
    maxp = font['maxp']; maxp.tableVersion = 0x00010000
    for k in ('maxZones', 'maxTwilightPoints', 'maxStorage', 'maxFunctionDefs', 'maxInstructionDefs',
              'maxStackElements', 'maxSizeOfInstructions', 'maxComponentElements'):
        setattr(maxp, k, 0)
    maxp.maxZones = 1; maxp.maxComponentDepth = 0
    font['head'].glyphDataFormat = 0; font['head'].indexToLocFormat = 0
    post = font['post']; post.formatType = 2.0; post.extraNames = []; post.mapping = {}
    post.glyphOrder = font.getGlyphOrder()
    font.sfntVersion = '\x00\x01\x00\x00'
    font['OS/2'].fsType = 0  # installable embedding
    out = path[:-4] + '.ttf'
    font.save(out)
    print('✓', out)
