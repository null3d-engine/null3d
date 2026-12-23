"""Rewrites a rock's GLB for a scene that draws it with a material of its own.

The new file keeps the meshes and their detail levels, leaves out the pictures and the material that
reads them, and gives each vertex a plain white color. A mesh with colors draws with the GPU program
of the rocks whose colors are painted, so the scene builds one program for both.

    python3 -I tools/samples/blender/bare_rock.py <in.glb> <out.glb>
"""

import json
import struct
import sys

JSON_CHUNK = 0x4E4F534A
BIN_CHUNK = 0x004E4942
ARRAY_BUFFER = 34962
UNSIGNED_BYTE = 5121


def read(path):
    """The JSON and the binary chunk of a GLB."""
    data = open(path, 'rb').read()
    size, kind = struct.unpack('<II', data[12:20])
    assert kind == JSON_CHUNK
    start = 20 + size
    length, kind = struct.unpack('<II', data[start : start + 8])
    assert kind == BIN_CHUNK
    return json.loads(data[20:start]), data[start + 8 : start + 8 + length]


def padded(data, fill):
    return data + fill * (-len(data) % 4)


def stored(view):
    """Where a view's bytes lie: in its own fields, or in those of its compressed form."""
    return view.get('extensions', {}).get('EXT_meshopt_compression', view)


def bare(doc, binary):
    """The document and its bytes with no picture, and with white vertex colors."""
    pictures = {image['bufferView'] for image in doc.pop('images', [])}
    for key in ('textures', 'samplers'):
        doc.pop(key, None)
    doc['materials'] = [
        {'name': material.get('name', 'rock'), 'pbrMetallicRoughness': {'metallicFactor': 0}}
        for material in doc['materials']
    ]
    doc['extensionsUsed'] = [name for name in doc['extensionsUsed'] if name != 'KHR_texture_basisu']
    if 'extensionsRequired' in doc:
        doc['extensionsRequired'] = [
            name for name in doc['extensionsRequired'] if name != 'KHR_texture_basisu'
        ]
    out = b''
    views = []
    moved = {}
    for index, view in enumerate(doc['bufferViews']):
        if index in pictures:
            continue
        place = stored(view)
        if place.get('buffer', 0) == 0:
            start = place.get('byteOffset', 0)
            place['byteOffset'] = len(out)
            out = padded(out + binary[start : start + place['byteLength']], b'\0')
        moved[index] = len(views)
        views.append(view)
    for accessor in doc['accessors']:
        if 'bufferView' in accessor:
            accessor['bufferView'] = moved[accessor['bufferView']]
    for mesh in doc['meshes']:
        for primitive in mesh['primitives']:
            count = doc['accessors'][primitive['attributes']['POSITION']]['count']
            views.append(
                {
                    'buffer': 0,
                    'byteOffset': len(out),
                    'byteLength': 4 * count,
                    'byteStride': 4,
                    'target': ARRAY_BUFFER,
                }
            )
            out += b'\xff' * (4 * count)
            primitive['attributes']['COLOR_0'] = len(doc['accessors'])
            doc['accessors'].append(
                {
                    'bufferView': len(views) - 1,
                    'componentType': UNSIGNED_BYTE,
                    'normalized': True,
                    'count': count,
                    'type': 'VEC4',
                }
            )
    doc['bufferViews'] = views
    doc['buffers'][0]['byteLength'] = len(out)
    return doc, out


def main(source, target):
    doc, binary = bare(*read(source))
    text = padded(json.dumps(doc, separators=(',', ':')).encode(), b' ')
    total = 12 + 8 + len(text) + 8 + len(binary)
    with open(target, 'wb') as file:
        file.write(struct.pack('<4sII', b'glTF', 2, total))
        file.write(struct.pack('<II', len(text), JSON_CHUNK) + text)
        file.write(struct.pack('<II', len(binary), BIN_CHUNK) + binary)


main(*sys.argv[1:])
