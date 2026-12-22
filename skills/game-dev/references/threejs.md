# Three.js recipe

Plain JavaScript modules with [Three.js](https://threejs.org/) 0.187, no build step: the game's source is in `game/`, which is also what the server serves. `<skill-dir>` is the folder of this skill's `SKILL.md`.

## Set up

```bash
mkdir -p game/three && cp -R <skill-dir>/assets/threejs-starter/. game/ && cp <skill-dir>/assets/serve.py game/serve.py
npm pack --silent three@0.187.0 --pack-destination /tmp
tar -xzf /tmp/three-0.187.0.tgz -C game/three --strip-components=1 package/LICENSE package/build/three.module.js package/build/three.core.js package/examples/jsm
```

The starter is a small playable 3D scene (catch the falling stars): `game/index.html` has the page, the score and the import map, and `game/main.js` has the game. Import `three`, and its extras such as `three/addons/loaders/GLTFLoader.js`.

## Build

There is nothing to build, but a script that does not parse gives a blank page. After each change, check every script you wrote:

```bash
node --input-type=module --check < game/main.js
```

Expect no output. Do not use `node --check game/main.js`: it reports no error for a broken module.

## Rules

- Load nothing from the network: no CDN, no remote fonts or models. Put files under `game/` and load them with a relative URL.
- Edit `game/index.html`, `game/main.js` and your own files. Leave `game/three/` and `game/serve.py` alone.
- Keep the starter's `resize()`: the game must fill its frame and follow its size.
- Move things by the frame's `delta`, not by a fixed step, and keep its 0.1 s limit.
- Three.js has no physics: compare positions, or use `Box3` and `Sphere`, for collisions.
- Share geometries and materials between objects, and call `dispose()` on the ones you stop using.
