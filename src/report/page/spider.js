import { add, ball, clamp, colour, colours, cross, directions, dot, ease, mix, placed, scaled, shape, stretched, subtract, tube, unit } from "./geometry.js";

const SIZE = 1.35;
const THIGH = 1.45;
const SHIN = 1.75;
const STEP_SECONDS = 0.13;
const [COBALT, DEEP, TEAL, APRICOT, PALE, INK, WHITE] = colours("#3557ee", "#2238b8", "#12a594", "#ff9a3d", "#ffc07a", "#15183f", "#ffffff");

function bodyShape() {
  const body = shape();
  const belly = [0, 1.08, -1.12];
  const reach = [0.82, 0.74, 1.02];
  ball(body, [0, 0.9, 0.18], [0.56, 0.4, 0.66], (ring) => (ring < 2 ? colour("#2cc4b2") : TEAL));
  ball(body, belly, reach, (ring) => (ring % 3 === 1 ? PALE : APRICOT), 9, 12);
  for (const d of directions(150)) {
    const root = add(belly, [d[0] * reach[0], d[1] * reach[1], d[2] * reach[2]]);
    tube(body, root, add(root, add(scaled(d, 0.24), [0, -0.02, -0.1])), 0.03, 0, d[1] > 0.3 ? PALE : APRICOT, 3);
  }
  for (const side of [-1, 1]) {
    ball(body, [side * 0.17, 1.2, 0.62], [0.15, 0.16, 0.13], () => INK, 6, 9);
    ball(body, [side * 0.13, 1.26, 0.73], [0.045, 0.045, 0.04], () => WHITE, 4, 6);
    ball(body, [side * 0.38, 1.12, 0.5], [0.075, 0.08, 0.07], () => INK, 5, 7);
    tube(body, [side * 0.2, 0.86, 0.72], [side * 0.34, 0.86, 1.12], 0.11, 0.1, COBALT);
    tube(body, [side * 0.34, 0.86, 1.12], [side * 0.26, 0.34, 1.42], 0.1, 0.06, DEEP);
    tube(body, [side * 0.12, 0.78, 0.74], [side * 0.1, 0.42, 0.92], 0.12, 0.05, DEEP);
  }
  return body;
}

function limbShape(startRadius, endRadius, rgb, tip) {
  const limb = shape();
  tube(limb, [0, 0, 0], [0, 0, 1], startRadius, endRadius, rgb, 7);
  ball(limb, [0, 0, 0], [startRadius * 1.12, startRadius * 1.12, 0.09], () => rgb, 5, 7);
  for (const [i, d] of directions(26).entries()) {
    const [x, y] = unit([d[0], d[2], 0]);
    const z = (i + 0.5) / 26;
    const radius = mix(startRadius, endRadius, z);
    tube(limb, [x * radius, y * radius, z], [x * (radius + 0.09), y * (radius + 0.09), z + 0.07], 0.018, 0, tip, 3);
  }
  return limb;
}

/** Eight legs: where each joins the body and where its foot rests, seen from the body. */
const LEGS = [0, 1, 2, 3].flatMap((pair) =>
  [-1, 1].map((side) => {
    const angle = [0.5, 1.15, 1.85, 2.55][pair];
    const reach = [2.15, 2, 2, 2.3][pair];
    return {
      side,
      pair,
      group: (pair + (side + 1) / 2) % 2,
      hip: [side * Math.sin(angle) * 0.46, 0.82, 0.2 + Math.cos(angle) * 0.46],
      rest: [side * Math.sin(angle) * reach, 0, 0.1 + Math.cos(angle) * reach],
    };
  }),
);

/** The knee that keeps both leg parts at their length, bent upwards. */
function knee(hip, foot) {
  const span = subtract(foot, hip);
  const far = clamp(Math.hypot(...span), 0.4, (THIGH + SHIN) * SIZE * 0.995);
  const along = unit(span);
  const [thigh, shin] = [THIGH * SIZE, SHIN * SIZE];
  const reach = (thigh * thigh - shin * shin + far * far) / (2 * far);
  const height = Math.sqrt(Math.max(0, thigh * thigh - reach * reach));
  const side = unit(cross(along, [0, 1, 0]));
  return add(hip, add(scaled(along, reach), scaled(cross(side, along), height)));
}

const turnBetween = (from, to) => Math.atan2(Math.sin(to - from), Math.cos(to - from));

/** The tarantula: it walks to a goal on its own feet, two sets of four at a time. */
export function createSpider(painter, start) {
  const meshes = { body: painter.mesh(bodyShape()), thigh: painter.mesh(limbShape(0.17, 0.12, COBALT, DEEP)), shin: painter.mesh(limbShape(0.12, 0.05, DEEP, COBALT)) };
  let [x, z, heading, speed, clock] = [start.x, start.z, start.heading, 0, 0];

  const toWorld = (p) => {
    const [s, c] = [Math.sin(heading) * SIZE, Math.cos(heading) * SIZE];
    return [x + p[0] * c + p[2] * s, p[1] * SIZE, z - p[0] * s + p[2] * c];
  };
  const feet = LEGS.map((leg) => ({ leg, at: toWorld(leg.rest), from: null, progress: 1 }));

  function moveBody(goal, dt) {
    const away = [goal.x - x, goal.z - z];
    const distance = Math.hypot(...away);
    speed = ease(speed, distance < 0.05 ? 0 : clamp(distance * 3.2, 0, 11), 9, dt);
    const travel = Math.min(distance, speed * dt);
    if (distance > 0.001) {
      x += (away[0] / distance) * travel;
      z += (away[1] / distance) * travel;
    }
    const wanted = distance > 0.6 ? Math.atan2(away[0], away[1]) : goal.heading;
    heading += turnBetween(heading, wanted) * (1 - Math.exp(-7 * dt));
  }

  function moveFoot(foot, dt) {
    const lead = scaled([Math.sin(heading), 0, Math.cos(heading)], speed * STEP_SECONDS * 0.9);
    const home = add(toWorld(foot.leg.rest), lead);
    if (foot.progress < 1) {
      foot.progress = Math.min(1, foot.progress + dt / STEP_SECONDS);
      foot.at = [mix(foot.from[0], home[0], foot.progress), Math.sin(foot.progress * Math.PI) * 0.5, mix(foot.from[2], home[2], foot.progress)];
      return;
    }
    const drift = Math.hypot(foot.at[0] - home[0], foot.at[2] - home[2]);
    const othersDown = feet.every((other) => other.leg.group === foot.leg.group || other.progress === 1);
    if ((drift > 0.34 && othersDown) || drift > 2.4) {
      foot.from = foot.at;
      foot.progress = 0;
    }
  }

  function update(goal, dt) {
    clock += dt;
    moveBody(goal, dt);
    for (const foot of feet) moveFoot(foot, dt);
  }

  /** The front right leg waves when the spider is home and has something to say. */
  function footPlace(foot, waving) {
    if (foot.leg.pair !== 0 || foot.leg.side !== -1 || waving < 0.01) return foot.at;
    const raised = toWorld([-2.15 + Math.sin(clock * 5.5) * 0.45, 2.85, 1.35]);
    return foot.at.map((value, axis) => mix(value, raised[axis], waving));
  }

  function items(waving) {
    const bob = Math.sin(clock * 2.2) * 0.03 + Math.min(speed, 6) * 0.012 * Math.sin(clock * 22);
    const drawn = [{ mesh: meshes.body, model: placed([x, bob, z], heading, SIZE) }];
    for (const foot of feet) {
      const hip = add(toWorld(foot.leg.hip), [0, bob, 0]);
      const end = footPlace(foot, waving);
      const joint = knee(hip, end);
      drawn.push({ mesh: meshes.thigh, model: stretched(hip, joint, SIZE) }, { mesh: meshes.shin, model: stretched(joint, end, SIZE) });
    }
    return drawn;
  }

  return { update, items, isNear: (goal) => dot([goal.x - x, 0, goal.z - z], [goal.x - x, 0, goal.z - z]) < 0.5 };
}
