import { clamp } from "./geometry.js";
import { createWorld } from "./world.js";

const night = JSON.parse(document.getElementById("night").textContent);
const find = (id) => document.getElementById(id);
const [stage, canvas, slider, playButton, clock, caption, card, tip] = ["stage", "scene", "slider", "play", "clock", "caption", "card", "tip"].map(find);
const calm = matchMedia("(prefers-reduced-motion: reduce)");
const world = createWorld(canvas, night);

const lastBuild = Math.max(night.startedAt, ...night.sources.map((s) => s.build?.endedAt ?? 0));
/** Night seconds per real second: the building is worth watching, the waiting is not. */
const rateAt = (at) => (at < lastBuild ? 190 : 1100);
const TRIP_SECONDS = 1.3;
const state = { at: night.endedAt, playing: false, selected: null, visible: true, last: 0 };

const sentence = {
  cleared: (s) => (s.rows > 0 ? `${s.rows.toLocaleString("en-US")} rows brought home.` : "Its terms allow it, but nothing was collected."),
  blocked: () => "It says no, so nothing was fetched.",
};

function facts(source) {
  const lines = [(sentence[source.outcome] ?? (() => "Its terms were unclear, so it was skipped."))(source)];
  if (source.build?.status === "merged") lines.push(source.build.fixed ? "New crawler, merged on the second version." : "New crawler, merged on the first version.");
  if (source.build !== null && source.build.status !== "merged") lines.push("Its new crawler failed a check and needs you.");
  if (source.cost > 0) lines.push(`Model cost $${source.cost.toFixed(4)}.`);
  return lines;
}

function paragraph(text, className) {
  const p = document.createElement("p");
  p.textContent = text;
  if (className !== undefined) p.className = className;
  return p;
}

function select(id) {
  state.selected = id;
  const source = night.sources.find((s) => s.id === id);
  card.hidden = source === undefined;
  if (source === undefined) return;
  const body = card.querySelector(".card-body");
  body.replaceChildren(paragraph(source.id, "card-name"), ...facts(source).map((text) => paragraph(text)));
  if (source.quote !== null) {
    const quote = document.createElement("blockquote");
    quote.textContent = source.quote;
    body.append(paragraph(source.outcome === "cleared" ? "What the Gatekeeper read:" : "What gave it pause:"), quote);
  }
  if (source.build?.url) {
    const link = document.createElement("a");
    link.href = source.build.url;
    link.textContent = `Open pull request ${source.build.pr}`;
    body.append(link);
  }
}

function clockText(at) {
  const event = night.events[0];
  const [hours, minutes] = event.clock.split(":").map(Number);
  const total = hours * 60 + minutes + Math.floor((at - event.at) / 60_000 + 0.0001);
  return `${String(Math.floor(total / 60) % 24).padStart(2, "0")}${String(total % 60).padStart(2, "0")}`;
}

function showTime() {
  const digits = clockText(state.at);
  if (clock.dataset.shown !== digits) {
    clock.dataset.shown = digits;
    for (const [i, use] of clock.querySelectorAll("use").entries()) use.setAttribute("href", `#digit-${digits[i]}`);
    slider.setAttribute("aria-valuetext", `${digits.slice(0, 2)}:${digits.slice(2)}`);
  }
  const event = night.events.findLast((e) => e.at <= state.at) ?? night.events[0];
  if (caption.textContent !== event.text) {
    caption.textContent = event.text;
    caption.dataset.kind = event.kind;
  }
  slider.value = String(Math.round(((state.at - night.startedAt) / (night.endedAt - night.startedAt)) * 1000));
}

function setMode() {
  const over = state.at >= night.endedAt;
  stage.dataset.mode = over ? "morning" : "night";
  let label = over ? "Replay the night" : "Play";
  if (state.playing) label = "Pause";
  playButton.textContent = label;
}

function seek(at) {
  state.at = clamp(at, night.startedAt, night.endedAt);
  showTime();
  setMode();
}

function play() {
  if (state.at >= night.endedAt) seek(night.startedAt);
  select(null);
  state.playing = true;
  setMode();
}

function pause() {
  state.playing = false;
  setMode();
}

function sizeCanvas() {
  const { width, height } = canvas.getBoundingClientRect();
  const sharp = Math.min(devicePixelRatio, 2);
  const [w, h] = [Math.round(width * sharp), Math.round(height * sharp)];
  if (canvas.width !== w || canvas.height !== h) Object.assign(canvas, { width: w, height: h });
  return { width, height };
}

function placeTip(size) {
  const spot = state.selected === null ? null : world.above(state.selected);
  tip.hidden = spot === null;
  if (spot === null) return;
  tip.textContent = state.selected;
  tip.style.transform = `translate(${Math.round(spot[0] * size.width)}px, ${Math.round(spot[1] * size.height)}px) translate(-50%, -100%)`;
}

function frame(now) {
  const dt = Math.min(0.05, (now - state.last) / 1000);
  state.last = now;
  if (state.playing) {
    seek(state.at + dt * 1000 * rateAt(state.at));
    if (state.at >= night.endedAt) {
      pause();
      world.lookHome();
    }
  }
  const size = sizeCanvas();
  const moment = { at: state.at, dt, playing: state.playing, selected: state.selected, still: calm.matches, size, trip: rateAt(state.at) * TRIP_SECONDS * 1000 };
  world.update(moment);
  world.render(moment);
  placeTip(size);
  if (state.visible) requestAnimationFrame(frame);
}

const pointOn = (event) => {
  const box = canvas.getBoundingClientRect();
  return [(event.clientX - box.left) / box.width, (event.clientY - box.top) / box.height];
};

function listenToCanvas() {
  let drag = null;
  canvas.addEventListener("pointerdown", (event) => {
    drag = { x: event.clientX, y: event.clientY, moved: 0 };
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener("pointermove", (event) => {
    if (drag === null) {
      canvas.style.cursor = world.plotAt(pointOn(event), canvas.getBoundingClientRect()) === null ? "grab" : "pointer";
      return;
    }
    const [dx, dy] = [event.clientX - drag.x, event.clientY - drag.y];
    world.turn(-dx * 0.006, event.pointerType === "mouse" ? dy * 0.004 : 0);
    drag = { x: event.clientX, y: event.clientY, moved: drag.moved + Math.abs(dx) + Math.abs(dy) };
  });
  canvas.addEventListener("pointerup", (event) => {
    if (drag !== null && drag.moved < 6) select(world.plotAt(pointOn(event), canvas.getBoundingClientRect()));
    drag = null;
  });
  canvas.addEventListener("pointercancel", () => {
    drag = null;
  });
}

function listen() {
  playButton.addEventListener("click", () => (state.playing ? pause() : play()));
  slider.addEventListener("input", () => {
    state.playing = false;
    seek(night.startedAt + (Number(slider.value) / 1000) * (night.endedAt - night.startedAt));
  });
  card.querySelector("button").addEventListener("click", () => select(null));
  for (const button of document.querySelectorAll("[data-source]")) {
    button.addEventListener("click", () => {
      pause();
      seek(night.endedAt);
      select(button.dataset.source);
      world.face(button.dataset.source);
      stage.scrollIntoView({ behavior: calm.matches ? "auto" : "smooth" });
    });
  }
  new IntersectionObserver(([entry]) => {
    const wasVisible = state.visible;
    state.visible = entry.isIntersecting;
    if (state.visible && !wasVisible) requestAnimationFrame(frame);
  }).observe(stage);
  listenToCanvas();
}

if (world === null) {
  document.body.classList.add("flat");
} else {
  listen();
  seek(night.endedAt);
  requestAnimationFrame(frame);
}
