# Blender models

Optional, for a 3D game in either engine: build 3D models with a Python script and [Blender](https://www.blender.org/) 5.3, and load them in the game as `.glb` files. Blender runs as a Python package, without a window or a graphics card.

Use it when the user asks for Blender or for detailed models. For boxes, spheres and simple combinations of them, the engine's own shapes are enough and need no download.

## Set up

Nothing to install first: `uv` gets Blender on the first run, a download of about 430 MB on Linux, and reuses it on later runs. There is no package for Linux on arm64 or for Intel Macs (`uname -sm`): there, use the engine's own shapes and tell the user why.

## Build the models

Write `models/make_models.py` at the workspace root. It makes every model of the game, one `.glb` file per model. This one makes a tree:

```python
import sys
from pathlib import Path

import bpy

OUT = Path(sys.argv[1])


def material(name, color):
    made = bpy.data.materials.new(name)
    made.use_nodes = True
    shader = made.node_tree.nodes["Principled BSDF"]
    shader.inputs["Base Color"].default_value = (*color, 1)
    shader.inputs["Roughness"].default_value = 0.8
    return made


def export(name):
    bpy.ops.export_scene.gltf(filepath=str(OUT / f"{name}.glb"), export_apply=True)


def tree():
    bpy.ops.wm.read_factory_settings(use_empty=True)  # start every model from an empty scene
    bark, leaf = material("bark", (0.25, 0.12, 0.05)), material("leaf", (0.05, 0.4, 0.1))
    bpy.ops.mesh.primitive_cylinder_add(radius=0.15, depth=1, location=(0, 0, 0.5))
    bpy.context.object.data.materials.append(bark)
    for i in range(3):
        bpy.ops.mesh.primitive_cone_add(vertices=12, radius1=0.8 - 0.2 * i, depth=0.8, location=(0, 0, 1.1 + 0.45 * i))
        bpy.context.object.data.materials.append(leaf)
        bpy.context.object.modifiers.new("bevel", "BEVEL").width = 0.03
    export("tree")


OUT.mkdir(parents=True, exist_ok=True)
tree()
```

Run it after each change, with the folder the engine loads from: `game/models` for Three.js, `godot/models` for Godot.

```bash
uv run --no-project --python 3.13 --with bpy==5.3.1 python models/make_models.py game/models > /tmp/blender.log 2>&1 || tail -20 /tmp/blender.log
ls -l game/models
```

Expect no output from the first command, and every model in the list. Then build the game as in the engine's recipe.

## Load a model

Three.js, in `game/main.js`:

```js
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

const tree = (await new GLTFLoader().loadAsync("./models/tree.glb")).scene;
scene.add(tree); // for more trees, add tree.clone()
```

Godot, in a 3D scene (the recipe's `--import` step imports the file first):

```gdscript
var tree: Node3D = preload("res://models/tree.glb").instantiate()
add_child(tree)
```

## Rules

- One Blender unit is one unit in the game. Blender's up is Z and the export turns it into the engines' Y: build the model standing on `z = 0`, with its front towards `-Y`, which becomes `+Z` in the game.
- Colors, roughness, metalness, emission and image textures reach the game. Blender's procedural textures, lights and cameras do not: light the scene in the engine.
- Keep models small, a few thousand triangles each: the player downloads them.
- Only build and export in the script. Do not render in Blender: look at the model in the game.
- Keep `models/make_models.py` out of `game/`: it is the models' source, and a later change edits it and runs it again.
