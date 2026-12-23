import { dot, groundShadow, multiply } from "./geometry.js";

const VERTEX = `#version 300 es
layout(location=0) in vec3 place;
layout(location=1) in vec3 paint;
uniform mat4 model, camera;
out vec3 world;
out vec3 base;
void main() {
  vec4 p = model * vec4(place, 1.0);
  world = p.xyz;
  base = paint;
  gl_Position = camera * p;
}`;

const FRAGMENT = `#version 300 es
precision highp float;
in vec3 world;
in vec3 base;
uniform vec3 light, sun, ambient, haze, tint;
uniform float plain, glow;
out vec4 pixel;
void main() {
  vec3 n = normalize(cross(dFdx(world), dFdy(world)));
  vec3 lit = base * (ambient + sun * max(dot(n, light), 0.0));
  float ripple = sin(world.z * 2.1 + sin(world.x * 0.55) * 1.7) * 0.012 * smoothstep(40.0, 8.0, length(world.xz));
  vec3 c = mix(mix(lit, base, glow), tint * (1.0 + ripple), plain);
  pixel = vec4(mix(c, haze, smoothstep(24.0, 66.0, length(world.xz))), 1.0);
}`;

const SKY_VERTEX = `#version 300 es
layout(location=0) in vec3 place;
out vec2 screen;
void main() {
  screen = place.xy;
  gl_Position = vec4(place.xy, 0.9999, 1.0);
}`;

const SKY_FRAGMENT = `#version 300 es
precision highp float;
in vec2 screen;
uniform vec3 right, up, forward, top, haze, moon, moonPaint;
uniform vec2 spread, shift;
uniform float stars;
out vec4 pixel;
float speck(vec3 cell) {
  return fract(sin(dot(cell, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
}
void main() {
  vec2 s = (screen - shift) * spread;
  vec3 ray = normalize(forward + right * s.x + up * s.y);
  vec3 c = mix(haze, top, smoothstep(-0.07, 0.1, ray.y));
  vec3 grid = ray * 130.0;
  float star = step(0.994, speck(floor(grid))) * smoothstep(0.45, 0.1, length(fract(grid) - 0.5));
  c += star * stars * smoothstep(-0.05, 0.02, ray.y);
  float disc = smoothstep(0.99935, 0.99943, dot(ray, moon));
  c += moonPaint * 0.22 * smoothstep(0.985, 1.0, dot(ray, moon)) * smoothstep(-0.065, 0.03, ray.y) * stars;
  pixel = vec4(mix(c, moonPaint, disc * stars), 1.0);
}`;

function program(gl, vertex, fragment) {
  const made = gl.createProgram();
  for (const [kind, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
    const shader = gl.createShader(kind);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(made, shader);
  }
  gl.linkProgram(made);
  if (!gl.getProgramParameter(made, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(made) ?? "the shaders did not link");
  const places = new Map();
  const at = (name) => {
    if (!places.has(name)) places.set(name, gl.getUniformLocation(made, name));
    return places.get(name);
  };
  return { made, at };
}

/** Draws flat-shaded shapes, their shadows and the sky. Returns null where WebGL 2 is missing. */
export function createPainter(canvas) {
  const gl = canvas.getContext("webgl2", { antialias: true, alpha: false });
  if (gl === null) return null;
  const solid = program(gl, VERTEX, FRAGMENT);
  const sky = program(gl, SKY_VERTEX, SKY_FRAGMENT);
  gl.enable(gl.DEPTH_TEST);

  function mesh({ vertices }) {
    const array = gl.createVertexArray();
    gl.bindVertexArray(array);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(vertices), gl.STATIC_DRAW);
    for (const slot of [0, 1]) {
      gl.enableVertexAttribArray(slot);
      gl.vertexAttribPointer(slot, 3, gl.FLOAT, false, 24, slot * 12);
    }
    return { array, count: vertices.length / 6 };
  }

  const cover = mesh({ vertices: [-1, -1, 0, 0, 0, 0, 3, -1, 0, 0, 0, 0, -1, 3, 0, 0, 0, 0] });

  function draw(item, model) {
    gl.uniformMatrix4fv(solid.at("model"), false, model);
    gl.uniform1f(solid.at("glow"), item.glow ?? 0);
    gl.bindVertexArray(item.mesh.array);
    gl.drawArrays(gl.TRIANGLES, 0, item.mesh.count);
  }

  function drawSky(view, light) {
    gl.useProgram(sky.made);
    for (const name of ["right", "up", "forward"]) gl.uniform3fv(sky.at(name), view[name]);
    for (const name of ["top", "haze", "moon", "moonPaint"]) gl.uniform3fv(sky.at(name), light[name]);
    gl.uniform2fv(sky.at("spread"), view.spread);
    gl.uniform2fv(sky.at("shift"), view.shift);
    gl.uniform1f(sky.at("stars"), light.stars);
    gl.bindVertexArray(cover.array);
    gl.depthMask(false);
    gl.drawArrays(gl.TRIANGLES, 0, cover.count);
    gl.depthMask(true);
  }

  function paint(view, light, ground, items) {
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    drawSky(view, light);
    gl.useProgram(solid.made);
    gl.uniformMatrix4fv(solid.at("camera"), false, view.camera);
    for (const name of ["light", "sun", "ambient", "haze"]) gl.uniform3fv(solid.at(name), light[name]);
    gl.uniform1f(solid.at("plain"), 1);
    gl.uniform3fv(solid.at("tint"), light.ground);
    draw(ground, ground.model);
    gl.uniform3fv(solid.at("tint"), light.shadow);
    const flatten = groundShadow(light.light);
    for (const item of items) if (item.shadow !== false) draw(item, multiply(flatten, item.model));
    gl.uniform1f(solid.at("plain"), 0);
    for (const item of items) draw(item, item.model);
  }

  return { mesh, paint };
}

/** Where a point of the scene falls on the canvas, from 0 to 1 each way; null when it is behind the camera. */
export function onScreen(camera, point) {
  const row = (r) => dot([camera[r], camera[r + 4], camera[r + 8]], point) + camera[r + 12];
  const w = row(3);
  return w <= 0 ? null : [(row(0) / w + 1) / 2, (1 - row(1) / w) / 2];
}
