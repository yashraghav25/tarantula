import { ball, clamp, colour, colours, directions, ease, lens, mix, multiply, placed, scaled, shape, stretched, subtract, TAU, tube, unit, viewFrom, add, cross } from "./geometry.js";
import { createPainter, onScreen } from "./painter.js";
import { createSpider } from "./spider.js";

const HALF_ANGLE = 0.35;
const DAY = { top: "#7fa4ff", haze: "#ffd9bd", ground: "#cdb2e2", shadow: "#a189c9", sun: [0.62, 0.5, 0.42], ambient: [0.62, 0.62, 0.72] };
const NIGHT = { top: "#0c0e36", haze: "#3a3f93", ground: "#3f3d82", shadow: "#2a2963", sun: [0.5, 0.52, 0.66], ambient: [0.42, 0.44, 0.66] };
const HOME = { x: 0, z: 0.4, heading: 0.32 };

/** Cocoons grow with the logarithm of their rows: 5 rows and 20,000 rows both have to be visible. */
const cocoonSize = (rows) => (rows === 0 ? 0 : 0.3 + 0.2 * Math.log10(rows + 1));

const still = (base) => placed(base, 0, 1);

function cocoonShape() {
  const cocoon = shape();
  const [silk, band] = colours("#ffa44d", "#ffe3c2");
  ball(cocoon, [0, 1, 0], [0.78, 1, 0.78], (ring) => (ring % 2 === 0 ? silk : band), 9, 11);
  return cocoon;
}

function cactusShape() {
  const cactus = shape();
  const [green, dark, spine] = colours("#1b9a7c", "#137a66", "#f7ecff");
  const trunk = (from, to, radius) => {
    tube(cactus, from, to, radius, radius * 0.94, green, 8);
    ball(cactus, to, [radius * 0.94, radius * 0.94, radius * 0.94], () => green, 5, 8);
  };
  trunk([0, 0, 0], [0, 1.7, 0], 0.3);
  tube(cactus, [0.2, 0.75, 0], [0.62, 0.85, 0], 0.15, 0.15, dark, 7);
  trunk([0.62, 0.8, 0], [0.62, 1.4, 0], 0.17);
  tube(cactus, [-0.2, 0.55, 0], [-0.58, 0.62, 0], 0.14, 0.14, dark, 7);
  trunk([-0.58, 0.58, 0], [-0.58, 1.05, 0], 0.16);
  for (const [i, d] of directions(46).entries()) {
    const out = unit([d[0], 0.12, d[2]]);
    const root = add([0, 0.12 + (i / 46) * 1.65, 0], scaled(out, 0.27));
    tube(cactus, root, add(root, scaled(out, 0.17)), 0.02, 0, spine, 3);
  }
  return cactus;
}

function stoneShape() {
  const stone = shape();
  const greys = colours("#b9b4dd", "#a7a1d2", "#958fc6");
  ball(stone, [0, 0.3, 0], [0.62, 0.46, 0.5], (ring) => greys[ring % 3], 5, 7);
  ball(stone, [0.5, 0.14, 0.24], [0.26, 0.2, 0.24], (ring) => greys[(ring + 1) % 3], 4, 6);
  return stone;
}

function flagShape() {
  const flag = shape();
  const [pole, cloth] = colours("#f1eeff", "#ff4f7b");
  tube(flag, [0, 0, 0], [0, 2.3, 0], 0.045, 0.035, pole, 5);
  flag.triangle([0.03, 2.25, 0], [0.03, 1.55, 0], [1.02, 1.9, 0.1], cloth);
  flag.triangle([0.03, 2.25, 0.02], [1.02, 1.9, 0.12], [0.03, 1.55, 0.02], cloth);
  return flag;
}

function silkShape() {
  const silk = shape();
  tube(silk, [0, 0, 0], [0, 0, 1], 0.035, 0.035, colour("#f3efff"), 4);
  return silk;
}

/** The burrow: a dark mouth, a rim of sand and a mat of silk. */
function burrowShape() {
  const burrow = shape();
  const [mouth, rim, mat] = colours("#1b1e4b", "#b79ad3", "#e8e1ff");
  const at = (radius, side, height) => [Math.cos((side / 28) * TAU) * radius, height, Math.sin((side / 28) * TAU) * radius];
  for (let side = 0; side < 28; side++) {
    burrow.triangle([0, 0.06, 0], at(0.95, side, 0.06), at(0.95, side + 1, 0.06), mouth);
    burrow.quad(at(0.95, side, 0.05), at(0.95, side + 1, 0.05), at(1.25, side + 1, 0.24), at(1.25, side, 0.24), rim);
    burrow.quad(at(1.25, side, 0.24), at(1.25, side + 1, 0.24), at(1.75, side + 1, 0.03), at(1.75, side, 0.03), side % 2 === 0 ? mat : rim);
  }
  return burrow;
}

function duneShape() {
  const dunes = shape();
  const tones = colours("#b79fe0", "#ab93d8", "#a089d2");
  for (let i = 0; i < 26; i++) {
    const angle = (i / 26) * TAU;
    const far = 50 + (i % 5) * 4;
    ball(dunes, [Math.cos(angle) * far, -0.6, Math.sin(angle) * far], [10 + (i % 4) * 2, 1.7 + (i % 3) * 0.7, 8], () => tones[i % 3], 6, 9);
  }
  return dunes;
}

function plateShape() {
  const plate = shape();
  for (let side = 0; side < 40; side++) {
    const at = (s) => [Math.cos((s / 40) * TAU) * 130, 0, Math.sin((s / 40) * TAU) * 130];
    plate.triangle([0, 0, 0], at(side), at(side + 1), [1, 1, 1]);
  }
  return plate;
}

const blend = (night, name) => {
  const [day, dark] = [DAY[name], NIGHT[name]].map((value) => (typeof value === "string" ? colour(value) : value));
  return day.map((value, i) => mix(value, dark[i], night));
};

/** What one source looks like at a moment of the night. */
function appearance(source, at) {
  const decided = at >= source.decidedAt;
  const cleared = decided && source.outcome === "cleared";
  const rows = source.collections.reduce((total, c) => (c.at <= at ? total + c.saved : total), 0);
  const failed = source.build !== null && source.build.status !== "merged" && at >= source.build.endedAt;
  return {
    thread: cleared ? 1 : 0,
    cocoon: cocoonSize(rows),
    cactus: decided && source.outcome === "blocked" ? 1 : 0,
    stone: decided && !cleared && source.outcome !== "blocked" ? 1 : 0,
    flag: failed ? 1 : 0,
  };
}

/** The desert, with one plot per source around the burrow in the order the Gatekeeper read them. */
export function createWorld(canvas, night) {
  const painter = createPainter(canvas);
  if (painter === null) return null;
  const meshes = Object.fromEntries(
    Object.entries({ cocoon: cocoonShape(), cactus: cactusShape(), stone: stoneShape(), flag: flagShape(), silk: silkShape(), burrow: burrowShape(), dunes: duneShape(), plate: plateShape() }).map(([name, made]) => [name, painter.mesh(made)]),
  );
  const pearl = shape();
  ball(pearl, [0, 0, 0], [0.17, 0.17, 0.17], () => colour("#fff3d6"), 5, 8);
  meshes.pearl = painter.mesh(pearl);

  const plots = night.sources.map((source, i) => {
    const angle = ((i + 0.5) / night.sources.length) * TAU;
    const radius = i % 2 === 0 ? 6.9 : 9.1;
    const outward = [Math.sin(angle), 0, Math.cos(angle)];
    return { source, angle, outward, at: scaled(outward, radius), radius, shown: { thread: 0, cocoon: 0, cactus: 0, stone: 0, flag: 0 } };
  });
  const spider = createSpider(painter, HOME);
  const look = { yaw: 0, pitch: 0.33, distance: 25, darkness: 0, wave: 0, narrow: 0 };
  let camera = still([0, 0, 0]);

  const builtAt = (at) => plots.find(({ source }) => source.build !== null && at >= source.build.startedAt && at < source.build.endedAt);

  function goalOf(plot) {
    if (plot === undefined) return HOME;
    const stop = scaled(plot.outward, plot.radius - 2.9);
    return { x: stop[0], z: stop[2], heading: plot.angle };
  }

  function plotItems(plot, at, selected) {
    const { shown, source } = plot;
    const size = source.id === selected ? 1.25 : 1;
    const facing = plot.angle;
    const items = [];
    if (shown.thread > 0.02) {
      const start = scaled(plot.outward, 1.7);
      items.push({ mesh: meshes.silk, model: stretched(add(start, [0, 0.06, 0]), add(start, add(scaled(plot.outward, (plot.radius - 1.7) * shown.thread), [0, 0.06, 0])), 1), glow: 0.5 });
    }
    for (const kind of ["cocoon", "cactus", "stone", "flag"]) if (shown[kind] > 0.02) items.push({ mesh: meshes[kind], model: placed(plot.at, facing, shown[kind] * size), glow: source.id === selected ? 0.35 : 0 });
    return items;
  }

  /** A pearl runs down the thread for each delivery. `trip` is how long that takes on the night's clock. */
  function deliveries(plot, at, trip) {
    return plot.source.collections
      .map((c) => (at - c.at) / trip)
      .filter((progress) => progress > 0 && progress < 1)
      .map((progress) => ({ mesh: meshes.pearl, model: placed(add(scaled(plot.outward, mix(plot.radius - 0.8, 1.6, progress)), [0, 0.3 + Math.sin(progress * Math.PI) * 0.5, 0]), 0, 1), glow: 1 }));
  }

  function aim(size) {
    const aspect = size.width / size.height;
    const wide = clamp((aspect - 0.8) / 0.6, 0, 1);
    const shift = [mix(0, 0.3, wide), mix(-0.27, -0.2, wide)];
    look.narrow = 1 - wide;
    const distance = look.distance * mix(1.4, 1.06, wide);
    const target = [0, 0.6, 0];
    const flat = Math.cos(look.pitch) * distance;
    const eye = add(target, [Math.sin(look.yaw) * flat, Math.sin(look.pitch) * distance, Math.cos(look.yaw) * flat]);
    camera = multiply(lens(HALF_ANGLE, aspect, shift), viewFrom(eye, target));
    const forward = unit(subtract(target, eye));
    const right = unit(cross(forward, [0, 1, 0]));
    const tan = Math.tan(HALF_ANGLE);
    return { camera, right, up: cross(right, forward), forward, spread: [tan * aspect, tan], shift };
  }

  /** The moon crosses the sky in front of the viewer during the shift, or on a phone stays clear of the clock; the sun comes up when it ends. */
  function lighting(at) {
    const through = clamp((at - night.startedAt) / (night.endedAt - night.startedAt), 0, 1);
    const dark = look.darkness;
    const swing = look.yaw + mix(mix(0.2, -0.36, through), -0.125, look.narrow);
    const moon = unit([-Math.sin(swing), Math.sin(through * Math.PI) * 0.03 + look.narrow * 0.04, -Math.cos(swing)]);
    const light = unit([mix(-0.9, 0.5, dark) + mix(0.5, -0.5, through) * dark, mix(0.75, 1.15, dark), mix(0.55, 0.35, dark)]);
    return { light, moon, moonPaint: colour("#ffe9c9"), stars: dark, ...Object.fromEntries(["top", "haze", "ground", "shadow", "sun", "ambient"].map((name) => [name, blend(dark, name)])) };
  }

  function update({ at, dt, playing, selected, still: calm }) {
    const over = at >= night.endedAt;
    const working = builtAt(at);
    const rate = calm ? 1000 : 7;
    for (const plot of plots) {
      const goal = appearance(plot.source, at);
      for (const kind of Object.keys(goal)) plot.shown[kind] = ease(plot.shown[kind], goal[kind], rate, dt);
    }
    look.darkness = ease(look.darkness, over ? 0 : 1, calm ? 1000 : 2.4, dt);
    const goal = goalOf(working);
    spider.update(goal, dt);
    look.wave = ease(look.wave, over && spider.isNear(HOME) && !calm ? 1 : 0, 4, dt);
    if (playing && working !== undefined) look.yaw += Math.atan2(Math.sin(working.angle - look.yaw), Math.cos(working.angle - look.yaw)) * (1 - Math.exp(-1.6 * dt));
    if (playing && working === undefined) look.yaw += dt * 0.12;
  }

  function render({ at, size, selected, trip }) {
    const view = aim(size);
    const items = [{ mesh: meshes.dunes, model: still([0, 0, 0]), shadow: false }, { mesh: meshes.burrow, model: still([0, 0, 0]), shadow: false }, ...spider.items(look.wave)];
    for (const plot of plots) items.push(...plotItems(plot, at, selected), ...deliveries(plot, at, trip));
    painter.paint(view, lighting(at), { mesh: meshes.plate, model: still([0, 0, 0]) }, items);
  }

  /** The plot nearest to a point on the canvas (0 to 1 each way), within reach of a fingertip. */
  function plotAt([x, y], size) {
    let [best, nearest] = [null, 34];
    for (const plot of plots) {
      const spot = onScreen(camera, add(plot.at, [0, 0.8, 0]));
      if (spot === null) continue;
      const distance = Math.hypot((spot[0] - x) * size.width, (spot[1] - y) * size.height);
      if (distance < nearest) [best, nearest] = [plot.source.id, distance];
    }
    return best;
  }

  const above = (id) => {
    const plot = plots.find((p) => p.source.id === id);
    return plot === undefined ? null : onScreen(camera, add(plot.at, [0, 2.6, 0]));
  };
  const face = (id) => {
    look.yaw = plots.find((p) => p.source.id === id)?.angle ?? look.yaw;
  };
  const turn = (yaw, pitch) => {
    look.yaw += yaw;
    look.pitch = clamp(look.pitch + pitch, 0.12, 0.95);
  };
  return { update, render, plotAt, above, face, turn, lookHome: () => { look.yaw = 0; } };
}
