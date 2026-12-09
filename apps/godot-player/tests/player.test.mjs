import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {runInNewContext} from 'node:vm';

const source = readFileSync(new URL('../src/player.js', import.meta.url), 'utf8');

function loadPlayer(globals = {}) {
  return runInNewContext(`${source.replace('export function', 'function')}\n({activate, boot});`, {BUILD_ASSETS: {}, ...globals});
}

test('activation registers the manifest page and returns the unregister callback', () => {
  const {activate} = loadPlayer();
  const unregister = () => {};
  const manifest = JSON.parse(readFileSync(new URL('../canvas-extension.json', import.meta.url)));
  const dispose = activate({apiVersion: '1', registerPage(id, mount) {
    assert.equal(id, manifest.contributes.pages[0].id);
    assert.equal(typeof mount, 'function');
    return unregister;
  }});
  assert.equal(dispose, unregister);
  assert.throws(() => activate({apiVersion: '0'}), /requires Canvas API 1/);
});

test('unknown routes display an error and dispose their mount', () => {
  const root = {remove() { this.removed = true; }};
  const {activate} = loadPlayer({document: {createElement: () => root}});
  activate({apiVersion: '1', registerPage(id, mount) {
    const dispose = mount({path: '/unknown', container: {append: node => assert.equal(node, root)}});
    assert.equal(root.textContent, 'Unknown Godot Player page.');
    dispose();
    assert.equal(root.removed, true);
  }});
});

async function simulateBoot({file, supportsWebGL = true} = {}) {
  const output = {};
  const parent = {};
  let onMessage;
  const {boot} = loadPlayer({
    document: {querySelector: () => output}, parent, WebAssembly, DecompressionStream,
    WebGL2RenderingContext: supportsWebGL ? function () {} : undefined,
    addEventListener(event, callback) {
      assert.equal(event, 'message');
      onMessage = callback;
    },
  });
  await boot();
  await onMessage({source: {}, data: {assets: {}, file}});
  assert.equal(output.textContent, undefined);
  await onMessage({source: parent, data: {assets: {}, file}});
  return output;
}

test('invalid pack explains the error and how to recover', async () => {
  const output = await simulateBoot({file: new Blob(['not a Godot pack'])});
  assert.match(output.textContent, /Choose a Godot \.pck file\. Use Restart demo to recover/);
});

test('missing WebGL support shows the runtime requirements', async () => {
  const output = await simulateBoot({supportsWebGL: false});
  assert.match(output.textContent, /WebGL 2, WebAssembly and DecompressionStream/);
});
