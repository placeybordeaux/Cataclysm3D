"""blender -b --factory-startup -P tools/blender/lineup.py"""
import json
import os
import sys

import bpy
from mathutils import Matrix, Vector

sys.path.insert(0, os.path.dirname(__file__))
import zombies as z

z.clear_scene()
with open(os.path.join(os.path.dirname(__file__), 'rigs.json')) as f:
    models = {m['model']: m for m in json.load(f)['models']}

for index, name in enumerate(('rake', 'mantle', 'maw')):
    md = models[name]
    obs = z.build_model(md, hi=True)
    for ob in z.assemble_preview(md, obs):
        ob.matrix_world = Matrix.Translation((1.32*(1-index)+.24,0,0)) @ Matrix.Rotation(.49,4,'Z') @ ob.matrix_world
    for ob in obs.values():
        ob.hide_render = True

cam = z.setup_render(1440, 760, 1.8)
cam.data.ortho_scale = 4.72
cam.location = (0,10,2.55)
cam.rotation_euler = (Vector((0,0,.89))-cam.location).to_track_quat('-Z','Y').to_euler()
bpy.ops.mesh.primitive_plane_add(size=100)
bpy.context.object.data.materials.append(z.make_material(z.fix((43,51,56)), {}))
scene = bpy.context.scene
scene.render.film_transparent = False
scene.render.filter_size = 1.2
scene.render.filepath = os.path.join(z.ROOT, 'docs/screenshots/sprite3d/sculpts.png')
bpy.ops.render.render(write_still=True)
