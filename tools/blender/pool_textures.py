"""Shrinks the two Poly Haven (CC0) sources to what the pool shader needs.

  blender -b --python tools/blender/pool_textures.py -- sky.hdr stone.jpg out_dir
"""
import bpy, os, sys
import numpy as np
sky, stone, out = sys.argv[sys.argv.index("--") + 1:][:3]


def save(px, w, h, name, q):
    im = bpy.data.images.new(name, w, h)
    im.colorspace_settings.name = "Non-Color"
    im.pixels.foreach_set(px.astype(np.float32).ravel())
    sc = bpy.context.scene
    sc.view_settings.view_transform = "Raw"
    sc.render.image_settings.file_format = "WEBP"
    sc.render.image_settings.color_mode = "RGB"
    sc.render.image_settings.quality = q
    im.save_render(os.path.join(out, name), scene=sc)


def load(path, w, h):
    im = bpy.data.images.load(os.path.abspath(path))
    im.colorspace_settings.name = "Non-Color"
    im.scale(w, h)
    a = np.empty(w * h * 4, np.float32)
    im.pixels.foreach_get(a)
    return a.reshape(h, w, 4)


a = load(sky, 512, 256)                       # linear radiance -> Reinhard + gamma 2 (the shader squares it)
a[..., :3] = np.sqrt(a[..., :3] / (1 + a[..., :3])); a[..., 3] = 1
save(a, 512, 256, "sky.webp", 82)
b = load(stone, 768, 768); b[..., 3] = 1
save(b, 768, 768, "stone.webp", 78)
