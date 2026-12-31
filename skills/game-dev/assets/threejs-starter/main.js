// A small playable starter: move the paddle with the arrow keys or the pointer,
// catch the falling stars, miss three and the game is over. Click or press Space to restart.
import * as THREE from "three";

const HALF_WIDTH = 6;
const PADDLE = { width: 2.2, height: 0.35, depth: 1 };
const SPEED = 10;
const SPAWN_Y = 10;

const renderer = new THREE.WebGLRenderer({ antialias: true });
document.body.prepend(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0f121f);
const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100);

const sun = new THREE.DirectionalLight(0xffffff, 2.5);
sun.position.set(3, 8, 6);
scene.add(sun, new THREE.AmbientLight(0x8fa8ff, 0.8));

const paddle = new THREE.Mesh(
  new THREE.BoxGeometry(PADDLE.width, PADDLE.height, PADDLE.depth),
  new THREE.MeshStandardMaterial({ color: 0x4dbfff }),
);
scene.add(paddle);
// Every star shares these, so removing one leaves nothing to dispose.
const starGeometry = new THREE.OctahedronGeometry(0.35);
const starMaterial = new THREE.MeshStandardMaterial({ color: 0xffcc40, emissive: 0x553300 });

const scoreText = document.querySelector("#score");
const messageText = document.querySelector("#message");
const keys = new Set();
let stars = [];
let spawnIn = 0;
let score = 0;
let lives = 3;
let over = false;

const clampToField = (x) => THREE.MathUtils.clamp(x, -HALF_WIDTH + PADDLE.width / 2, HALF_WIDTH - PADDLE.width / 2);

function restart() {
  for (const star of stars) scene.remove(star);
  stars = [];
  spawnIn = 0;
  score = 0;
  lives = 3;
  over = false;
}

function update(delta) {
  const direction = Number(keys.has("ArrowRight")) - Number(keys.has("ArrowLeft"));
  paddle.position.x = clampToField(paddle.position.x + direction * SPEED * delta);
  spawnIn -= delta;
  if (spawnIn <= 0) {
    const star = new THREE.Mesh(starGeometry, starMaterial);
    star.position.set(THREE.MathUtils.randFloatSpread(2 * HALF_WIDTH - 1), SPAWN_Y, 0);
    scene.add(star);
    stars.push(star);
    spawnIn = THREE.MathUtils.randFloat(0.5, 1.1);
  }
  stars = stars.filter((star) => {
    star.position.y -= (3 + score * 0.1) * delta;
    star.rotation.y += 3 * delta;
    const caught = Math.abs(star.position.y) < 0.4 && Math.abs(star.position.x - paddle.position.x) < PADDLE.width / 2 + 0.2;
    const missed = star.position.y < -1.5;
    if (caught) score += 1;
    if (missed) lives -= 1;
    if (caught || missed) scene.remove(star);
    return !caught && !missed;
  });
  over = lives <= 0;
}

function resize() {
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight;
  // Step back in a narrow window, so the whole field stays in view.
  const halfHeight = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  camera.position.set(0, 5, Math.max(13, (HALF_WIDTH + 0.5) / (halfHeight * camera.aspect)));
  camera.lookAt(0, 4, 0);
  camera.updateProjectionMatrix();
}

const raycaster = new THREE.Raycaster();
const field = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
const pointed = new THREE.Vector3();

addEventListener("resize", resize);
addEventListener("pointermove", (event) => {
  if (over) return;
  raycaster.setFromCamera(new THREE.Vector2((event.clientX / innerWidth) * 2 - 1, 1 - (event.clientY / innerHeight) * 2), camera);
  if (raycaster.ray.intersectPlane(field, pointed)) paddle.position.x = clampToField(pointed.x);
});
addEventListener("pointerdown", () => {
  if (over) restart();
});
addEventListener("keydown", (event) => {
  if (["ArrowLeft", "ArrowRight", "Space"].includes(event.code)) event.preventDefault();
  keys.add(event.code);
  if (over && event.code === "Space") restart();
});
addEventListener("keyup", (event) => keys.delete(event.code));
addEventListener("blur", () => keys.clear());

resize();
let last = performance.now();
renderer.setAnimationLoop((now) => {
  // A hidden tab stops the loop: never catch up on more than 0.1 s.
  const delta = Math.min((now - last) / 1000, 0.1);
  last = now;
  if (!over) update(delta);
  scoreText.textContent = `Score ${score}   Lives ${lives}`;
  messageText.textContent = over ? `Game over: ${score} stars. Click or Space to play again` : "";
  renderer.render(scene, camera);
});
