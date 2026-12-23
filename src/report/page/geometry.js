export const TAU = Math.PI * 2;

export const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const subtract = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scaled = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const unit = (a) => scaled(a, 1 / (Math.hypot(...a) || 1));
export const mix = (a, b, k) => a + (b - a) * k;
export const clamp = (x, low, high) => Math.min(high, Math.max(low, x));
/** Moves a value towards a goal at a rate that does not depend on the frame time. */
export const ease = (value, goal, rate, dt) => mix(goal, value, Math.exp(-rate * dt));

export function colour(hex) {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export const colours = (...hexes) => hexes.map((hex) => colour(hex));

/** Matrices are column-major, as WebGL reads them. */
export function multiply(a, b) {
  const out = new Float32Array(16);
  for (let column = 0; column < 4; column++) {
    for (let row = 0; row < 4; row++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += a[k * 4 + row] * b[column * 4 + k];
      out[column * 4 + row] = sum;
    }
  }
  return out;
}

/** Position, turn about the vertical axis, and size. */
export function placed([x, y, z], turn, size) {
  const [s, c] = [Math.sin(turn) * size, Math.cos(turn) * size];
  return new Float32Array([c, 0, -s, 0, 0, size, 0, 0, s, 0, c, 0, x, y, z, 1]);
}

/** Lays a shape built along +z, one unit long, from one point to another. */
export function stretched(from, to, thickness) {
  const along = subtract(to, from);
  const z = unit(along);
  const x = unit(cross(Math.abs(z[1]) > 0.95 ? [1, 0, 0] : [0, 1, 0], z));
  const y = cross(z, x);
  return new Float32Array([...scaled(x, thickness), 0, ...scaled(y, thickness), 0, ...along, 0, ...from, 1]);
}

/** Flattens a shape onto the ground along the light. */
export function groundShadow([lx, ly, lz]) {
  return new Float32Array([1, 0, 0, 0, -lx / ly, 0, -lz / ly, 0, 0, 0, 1, 0, 0, 0.02, 0, 1]);
}

export function viewFrom(eye, target) {
  const z = unit(subtract(eye, target));
  const x = unit(cross([0, 1, 0], z));
  const y = cross(z, x);
  return new Float32Array([x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -dot(x, eye), -dot(y, eye), -dot(z, eye), 1]);
}

/** A perspective whose centre is shifted on screen, so the scene can sit beside the text. */
export function lens(halfAngle, aspect, [shiftX, shiftY]) {
  const f = 1 / Math.tan(halfAngle);
  const [near, far] = [0.5, 140];
  return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, -shiftX, -shiftY, (far + near) / (near - far), -1, 0, 0, (2 * far * near) / (near - far), 0]);
}

/** A list of coloured triangles: nine numbers of place and nine of colour each. */
export function shape() {
  const vertices = [];
  const triangle = (a, b, c, rgb) => {
    for (const p of [a, b, c]) vertices.push(...p, ...rgb);
  };
  const quad = (a, b, c, d, rgb) => {
    triangle(a, b, c, rgb);
    triangle(a, c, d, rgb);
  };
  return { vertices, triangle, quad };
}

/** An ellipsoid with flat faces. `paint` gives the colour of each ring, from the top down. */
export function ball(into, centre, radii, paint, rings = 7, sides = 10) {
  const point = (ring, side) => {
    const [polar, around] = [(ring / rings) * Math.PI, ((side + (ring % 2) / 2) / sides) * TAU];
    return add(centre, [Math.sin(polar) * Math.cos(around) * radii[0], Math.cos(polar) * radii[1], Math.sin(polar) * Math.sin(around) * radii[2]]);
  };
  for (let ring = 0; ring < rings; ring++) {
    for (let side = 0; side < sides; side++) into.quad(point(ring, side), point(ring, side + 1), point(ring + 1, side + 1), point(ring + 1, side), paint(ring));
  }
}

/** A tapered tube between two points; an end radius of 0 makes a spike. */
export function tube(into, from, to, startRadius, endRadius, rgb, sides = 6) {
  const z = unit(subtract(to, from));
  const x = unit(cross(Math.abs(z[1]) > 0.95 ? [1, 0, 0] : [0, 1, 0], z));
  const y = cross(z, x);
  const point = (centre, radius, side) => {
    const angle = (side / sides) * TAU;
    return add(centre, add(scaled(x, Math.cos(angle) * radius), scaled(y, Math.sin(angle) * radius)));
  };
  for (let side = 0; side < sides; side++) {
    into.quad(point(from, startRadius, side), point(from, startRadius, side + 1), point(to, endRadius, side + 1), point(to, endRadius, side), rgb);
    into.triangle(to, point(to, endRadius, side), point(to, endRadius, side + 1), rgb);
  }
}

/** Evenly spread directions, always the same ones. */
export function directions(count) {
  return Array.from({ length: count }, (_, i) => {
    const y = 1 - (2 * i + 1) / count;
    const around = i * 2.399963;
    const r = Math.sqrt(1 - y * y);
    return [Math.cos(around) * r, y, Math.sin(around) * r];
  });
}
