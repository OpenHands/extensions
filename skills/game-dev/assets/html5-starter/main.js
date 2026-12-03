// Starter scene: move with the arrow keys or WASD (or tap/click a spot) and
// collect the stars. Replace it with the game the user asked for.

const WIDTH = 800;
const HEIGHT = 600;
const SPEED = 260;

class PlayScene extends Phaser.Scene {
  constructor() {
    super("play");
  }

  create() {
    // Textures are drawn at runtime, so the starter needs no image files.
    const graphics = this.add.graphics();
    graphics.fillStyle(0x5eb3e7).fillRect(0, 0, 32, 32).generateTexture("player", 32, 32);
    graphics.clear().fillStyle(0xf3ce49).fillCircle(8, 8, 8).generateTexture("star", 16, 16);
    graphics.destroy();

    this.player = this.physics.add.image(WIDTH / 2, HEIGHT / 2, "player").setCollideWorldBounds(true);
    this.star = this.physics.add.image(0, 0, "star");
    this.placeStar();
    this.score = 0;
    this.scoreText = this.add.text(16, 16, "Score: 0", { fontFamily: "sans-serif", fontSize: "24px", color: "#eef2f7" });
    this.add.text(16, HEIGHT - 36, "Arrow keys, WASD, or click to move", { fontFamily: "sans-serif", fontSize: "18px", color: "#a3b0c4" });
    this.physics.add.overlap(this.player, this.star, () => {
      this.score += 1;
      this.scoreText.setText(`Score: ${this.score}`);
      this.placeStar();
    });

    this.keys = this.input.keyboard.addKeys("UP,DOWN,LEFT,RIGHT,W,A,S,D");
    this.target = null;
    this.input.on("pointerdown", (pointer) => {
      this.target = new Phaser.Math.Vector2(pointer.worldX, pointer.worldY);
    });
  }

  placeStar() {
    this.star.setPosition(Phaser.Math.Between(32, WIDTH - 32), Phaser.Math.Between(64, HEIGHT - 32));
  }

  update() {
    const k = this.keys;
    const x = (k.RIGHT.isDown || k.D.isDown) - (k.LEFT.isDown || k.A.isDown);
    const y = (k.DOWN.isDown || k.S.isDown) - (k.UP.isDown || k.W.isDown);
    if (x || y) {
      this.target = null;
      this.player.setVelocity(x * SPEED, y * SPEED);
    } else if (this.target && Phaser.Math.Distance.BetweenPoints(this.player, this.target) > 8) {
      this.physics.moveToObject(this.player, this.target, SPEED);
    } else {
      this.target = null;
      this.player.setVelocity(0, 0);
    }
  }
}

new Phaser.Game({
  type: Phaser.AUTO,
  parent: "game",
  width: WIDTH,
  height: HEIGHT,
  backgroundColor: "#0b0e14",
  physics: { default: "arcade" },
  scale: { mode: Phaser.Scale.FIT, autoCenter: Phaser.Scale.CENTER_BOTH },
  scene: [PlayScene],
});
