extends Node2D
# A small playable starter: move the paddle with the arrow keys or the pointer,
# catch the falling stars, miss three and the game is over. Click or press Space to restart.

const SIZE := Vector2(800, 600)
const PADDLE := Vector2(110, 16)
const SPEED := 520.0

var paddle_x := SIZE.x / 2
var stars: Array[Vector2] = []
var spawn_in := 0.0
var score := 0
var lives := 3
var over := false


func _process(delta: float) -> void:
	if over:
		queue_redraw()
		return
	var direction := Input.get_axis("ui_left", "ui_right")
	paddle_x = clampf(paddle_x + direction * SPEED * delta, PADDLE.x / 2, SIZE.x - PADDLE.x / 2)
	spawn_in -= delta
	if spawn_in <= 0.0:
		stars.append(Vector2(randf_range(20, SIZE.x - 20), -10))
		spawn_in = randf_range(0.5, 1.1)
	for i in range(stars.size() - 1, -1, -1):
		stars[i].y += (180 + score * 6) * delta
		var star := stars[i]
		if star.y >= SIZE.y - 40 and star.y <= SIZE.y - 20 and absf(star.x - paddle_x) <= PADDLE.x / 2 + 8:
			score += 1
			stars.remove_at(i)
		elif star.y > SIZE.y:
			lives -= 1
			stars.remove_at(i)
	over = lives <= 0
	queue_redraw()


func _input(event: InputEvent) -> void:
	if event is InputEventMouseMotion and not over:
		paddle_x = clampf(event.position.x, PADDLE.x / 2, SIZE.x - PADDLE.x / 2)
	var pressed: bool = (event is InputEventMouseButton and event.pressed) or event.is_action_pressed("ui_accept")
	if over and pressed:
		stars.clear()
		score = 0
		lives = 3
		over = false


func _draw() -> void:
	var font := ThemeDB.fallback_font
	draw_rect(Rect2(paddle_x - PADDLE.x / 2, SIZE.y - 36, PADDLE.x, PADDLE.y), Color(0.3, 0.75, 1.0))
	for star in stars:
		draw_circle(star, 9, Color(1.0, 0.8, 0.25))
	draw_string(font, Vector2(16, 32), "Score %d   Lives %d" % [score, lives], HORIZONTAL_ALIGNMENT_LEFT, -1, 22)
	draw_string(font, Vector2(16, SIZE.y - 8), "Arrows or mouse to move", HORIZONTAL_ALIGNMENT_LEFT, -1, 14, Color(1, 1, 1, 0.6))
	if over:
		draw_string(font, Vector2(0, SIZE.y / 2), "Game over: %d stars. Click or Space to play again" % score, HORIZONTAL_ALIGNMENT_CENTER, SIZE.x, 26)
