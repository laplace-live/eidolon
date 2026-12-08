// The Motion Viewer page: her VRM on a stage, the clip list, ratings saved to picks.json.

import {
  VRM_BONE_PARENTS as PARENT,
  readVrma,
  unityAnimToVrma,
} from "@laplace.live/eidolon-sdk/avatar";
import {
  type VRM,
  VRMExpressionPresetName,
  type VRMHumanBoneName,
  VRMLoaderPlugin,
  VRMUtils,
} from "@pixiv/three-vrm";
import {
  createVRMAnimationClip,
  type VRMAnimation,
  VRMAnimationLoaderPlugin,
  VRMLookAtQuaternionProxy,
} from "@pixiv/three-vrm-animation";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import type { ClipPick, Picks } from "../export.ts";
import type { Clip } from "../library.ts";
import { SLOTS, type Slot, slotLabel } from "../slots.ts";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

const SOURCE_LABEL: Record<string, string> = {
  cmu: "CMU mocap",
  quaternius: "Quaternius",
  kaykit: "KayKit",
  staystill: "StayStill",
  chatvrm: "ChatVRM",
  ardy: "ARDY (generated)",
  own: "Own recording",
  dropped: "Dropped file",
};
const RATING_LABEL: Record<number, string> = { 1: "No", 2: "Maybe", 3: "Keep", 4: "Love" };

const sourceLabel = (c: Clip) =>
  c.reference ? `${c.reference} (reference)` : (SOURCE_LABEL[c.source] ?? c.source);

const state = {
  clips: [] as Clip[],
  picks: { version: 1, picks: {} } as Picks,
  rows: [] as Clip[],
  current: null as Clip | null,
  vrm: null as VRM | null,
  mixer: null as THREE.AnimationMixer | null,
  action: null as THREE.AnimationAction | null,
  fadingFrom: null as THREE.AnimationAction | null,
  duration: 0,
  playing: true,
  loopIn: null as number | null,
  loopOut: null as number | null,
  loadToken: 0,
  modelToken: 0,
  folded: [] as string[],
  dropped: new Map<string, Uint8Array>(),
};

const storage = {
  get(key: string): string | null {
    try {
      return localStorage.getItem(`motion-viewer.${key}`);
    } catch {
      return null;
    }
  },
  set(key: string, value: string): void {
    try {
      localStorage.setItem(`motion-viewer.${key}`, value);
    } catch {}
  },
};

// ---------- stage ----------
const canvas = $<HTMLCanvasElement>("stage");
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x2a2e37);
const camera = new THREE.PerspectiveCamera(30, 1, 0.05, 100);
camera.position.set(0, 1, 4);
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.target.set(0, 0.85, 0);
const light = new THREE.DirectionalLight(0xffffff, Math.PI);
light.position.set(0.6, 1.4, 1.6);
scene.add(light, new THREE.AmbientLight(0xffffff, 0.4));
scene.add(new THREE.GridHelper(8, 16, 0x5a6070, 0x3a3f4b));
const shadow = new THREE.Mesh(
  new THREE.CircleGeometry(0.35, 48),
  new THREE.MeshBasicMaterial({
    color: 0x000000,
    transparent: true,
    opacity: 0.25,
    depthWrite: false,
  }),
);
shadow.rotation.x = -Math.PI / 2;
shadow.position.y = 0.002;
scene.add(shadow);

function resize(): void {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  const ratio = renderer.getPixelRatio();
  if (canvas.width !== Math.floor(w * ratio) || canvas.height !== Math.floor(h * ratio)) {
    renderer.setSize(w, h, false);
    camera.aspect = w / Math.max(1, h);
    camera.updateProjectionMatrix();
  }
}

const framing = { height: 1.55, headY: 1.42, chestY: 1.15 };
type CameraKind = "full" | "bust" | "face";
function setCamera(kind: CameraKind): void {
  const hips = state.vrm?.humanoid.getNormalizedBoneNode("hips");
  const at = hips ? hips.getWorldPosition(new THREE.Vector3()) : new THREE.Vector3();
  let target: THREE.Vector3;
  let dist: number;
  if (kind === "face") {
    target = new THREE.Vector3(at.x, framing.headY + 0.06, at.z);
    dist = 0.75;
  } else if (kind === "bust") {
    target = new THREE.Vector3(at.x, (framing.chestY + framing.headY) / 2 + 0.06, at.z);
    dist = 1.6;
  } else {
    target = new THREE.Vector3(at.x, framing.height * 0.5, at.z);
    dist = (framing.height * 0.62) / Math.tan(THREE.MathUtils.degToRad(15));
  }
  controls.target.copy(target);
  camera.position.set(at.x, target.y + (kind === "full" ? 0.15 : 0.02), at.z + dist);
  for (const k of ["full", "bust", "face"]) $(`cam-${k}`).classList.toggle("on", k === kind);
  storage.set("camera", kind);
}

// ---------- model ----------
async function fetchWithProgress(
  url: string,
  onProgress: (got: number, total: number) => void,
): Promise<ArrayBuffer> {
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`${url}: ${res.status}`);
  const total = Number(res.headers.get("content-length")) || 0;
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    onProgress(got, total);
  }
  const buf = new Uint8Array(got);
  let o = 0;
  for (const c of chunks) {
    buf.set(c, o);
    o += c.length;
  }
  return buf.buffer;
}

/** `token` is the load's `state.modelToken`: a model picked since then wins. */
async function loadModel(buffer: ArrayBuffer, token: number): Promise<void> {
  if (token !== state.modelToken) return;
  $("loading").textContent = "Building the model…";
  const loader = new GLTFLoader();
  loader.register((parser) => new VRMLoaderPlugin(parser));
  const gltf = await loader.parseAsync(buffer, "");
  if (token !== state.modelToken) return;
  const vrm = gltf.userData.vrm as VRM;
  VRMUtils.removeUnnecessaryVertices(gltf.scene);
  VRMUtils.combineSkeletons(gltf.scene);
  if (vrm.meta?.metaVersion === "0") VRMUtils.rotateVRM0(vrm);
  vrm.scene.traverse((o) => {
    o.frustumCulled = false;
  });
  if (state.vrm) {
    scene.remove(state.vrm.scene);
    VRMUtils.deepDispose(state.vrm.scene);
  }
  scene.add(vrm.scene);
  state.vrm = vrm;
  state.mixer = new THREE.AnimationMixer(vrm.scene);
  state.action = null;
  state.fadingFrom = null;
  vrm.scene.updateMatrixWorld(true);
  const head = vrm.humanoid.getNormalizedBoneNode("head")?.getWorldPosition(new THREE.Vector3());
  const chest = (
    vrm.humanoid.getNormalizedBoneNode("upperChest") ?? vrm.humanoid.getNormalizedBoneNode("chest")
  )?.getWorldPosition(new THREE.Vector3());
  const box = new THREE.Box3().setFromObject(vrm.scene);
  framing.height = Math.max(box.max.y, (head?.y ?? 1.4) + 0.14);
  if (head) framing.headY = head.y;
  if (chest) framing.chestY = chest.y;
  if (vrm.lookAt) {
    vrm.lookAt.target = $<HTMLInputElement>("opt-eyes").checked ? camera : undefined;
    // createVRMAnimationClip looks for this proxy (its own class) and warns when it has to make one.
    const proxy = new VRMLookAtQuaternionProxy(vrm.lookAt);
    proxy.name = "VRMLookAtQuaternionProxy";
    vrm.scene.add(proxy);
  }
  buildExpressionToggles(vrm);
  $("loading").textContent = "";
  setCamera((storage.get("camera") as CameraKind | null) ?? "full");
  if (state.current) await playClip(state.current);
}

async function loadModelFromServer(index: number): Promise<void> {
  const token = ++state.modelToken;
  const buffer = await fetchWithProgress(`/api/model?i=${index}`, (got, total) => {
    if (token !== state.modelToken) return;
    $("loading").textContent =
      `Loading the model… ${total ? `${Math.round((100 * got) / total)}%` : `${Math.round(got / 1e6)} MB`}`;
  });
  await loadModel(buffer, token);
}

function buildExpressionToggles(vrm: VRM): void {
  const presets = new Set<string>(Object.values(VRMExpressionPresetName));
  const custom = (vrm.expressionManager?.expressions ?? [])
    .map((e) => e.expressionName)
    .filter((n) => !presets.has(n));
  const box = $("expressions");
  box.textContent = "";
  if (!custom.length) return;
  const heading = document.createElement("h2");
  heading.textContent = "Custom Expressions";
  heading.style.marginTop = "10px";
  box.append(heading);
  const saved = JSON.parse(storage.get("expressions") ?? "{}") as Record<string, boolean>;
  for (const name of custom) {
    const label = document.createElement("label");
    label.className = "check";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = Boolean(saved[name]);
    vrm.expressionManager?.setValue(name, input.checked ? 1 : 0);
    input.addEventListener("change", () => {
      vrm.expressionManager?.setValue(name, input.checked ? 1 : 0);
      saved[name] = input.checked;
      storage.set("expressions", JSON.stringify(saved));
      input.blur();
    });
    label.append(input, ` ${name}`);
    box.append(label);
  }
}

// ---------- clips ----------
const animLoader = new GLTFLoader();
animLoader.register((parser) => new VRMAnimationLoaderPlugin(parser));

function composeTracks(
  parentTrack: THREE.KeyframeTrack,
  childTrack: THREE.KeyframeTrack,
): THREE.QuaternionKeyframeTrack {
  const times = Float32Array.from(new Set([...parentTrack.times, ...childTrack.times])).sort();
  const pi = new THREE.QuaternionLinearInterpolant(
    parentTrack.times,
    parentTrack.values,
    4,
    new Float32Array(4),
  );
  const ci = new THREE.QuaternionLinearInterpolant(
    childTrack.times,
    childTrack.values,
    4,
    new Float32Array(4),
  );
  const values = new Float32Array(times.length * 4);
  const p = new THREE.Quaternion();
  const c = new THREE.Quaternion();
  times.forEach((t, i) => {
    p.fromArray(pi.evaluate(t));
    c.fromArray(ci.evaluate(t));
    p.multiply(c)
      .normalize()
      .toArray(values, i * 4);
  });
  return new THREE.QuaternionKeyframeTrack(childTrack.name, Array.from(times), Array.from(values));
}

// three-vrm-animation drops a track for a bone the model lacks (hers has no upperChest), and with it
// that bone's rotation for everything above it. Fold such tracks into the children instead.
function foldMissingBones(vrmAnimation: VRMAnimation, vrm: VRM): string[] {
  const rot = vrmAnimation.humanoidTracks.rotation;
  const folded: string[] = [];
  for (const bone of Object.keys(PARENT) as VRMHumanBoneName[]) {
    const track = rot.get(bone);
    if (!track || vrm.humanoid.getNormalizedBoneNode(bone)) continue;
    for (const child of Object.keys(PARENT).filter(
      (b) => PARENT[b] === bone,
    ) as VRMHumanBoneName[]) {
      const childTrack = rot.get(child);
      rot.set(
        child,
        childTrack
          ? composeTracks(track, childTrack)
          : (track.clone() as THREE.QuaternionKeyframeTrack),
      );
    }
    rot.delete(bone);
    folded.push(bone);
  }
  return folded;
}

/** Undoes the hips' mean heading so the clip faces the camera. */
function faceFront(vrmAnimation: VRMAnimation): void {
  const hips = vrmAnimation.humanoidTracks.rotation.get("hips");
  if (!hips) return;
  const q = new THREE.Quaternion();
  const f = new THREE.Vector3();
  let x = 0;
  let z = 0;
  for (let i = 0; i < hips.values.length; i += 4) {
    f.set(0, 0, 1).applyQuaternion(q.fromArray(hips.values, i));
    x += f.x;
    z += f.z;
  }
  const yaw = new THREE.Quaternion().setFromAxisAngle(
    new THREE.Vector3(0, 1, 0),
    -Math.atan2(x, z),
  );
  for (let i = 0; i < hips.values.length; i += 4)
    q.fromArray(hips.values, i).premultiply(yaw).toArray(hips.values, i);
  const pos = vrmAnimation.humanoidTracks.translation.get("hips");
  if (pos) {
    const v = new THREE.Vector3();
    for (let i = 0; i < pos.values.length; i += 3)
      v.fromArray(pos.values, i).applyQuaternion(yaw).toArray(pos.values, i);
  }
}

function placeHips(clip: THREE.AnimationClip, vrm: VRM, inPlace: boolean): void {
  const track = clip.tracks.find((t) => t.name.endsWith(".position"));
  if (!track) return;
  const rest = vrm.humanoid.normalizedRestPose.hips?.position ?? [0, 0, 0];
  const v = track.values;
  const x0 = v[0] ?? 0;
  const z0 = v[2] ?? 0;
  for (let i = 0; i < v.length; i += 3) {
    v[i] = (rest[0] ?? 0) + (inPlace ? 0 : v[i]! - x0);
    v[i + 2] = (rest[2] ?? 0) + (inPlace ? 0 : v[i + 2]! - z0);
  }
}

async function clipBytes(clip: Clip): Promise<ArrayBuffer> {
  const dropped = state.dropped.get(clip.id);
  if (dropped) return dropped.slice().buffer;
  const res = await fetch(`/api/clip?id=${encodeURIComponent(clip.id)}`);
  if (!res.ok) throw new Error(`${clip.id}: ${res.status} ${await res.text()}`);
  return res.arrayBuffer();
}

function retire(action: THREE.AnimationAction | null): void {
  if (!action || action === state.action) return;
  action.stop();
  state.mixer?.uncacheClip(action.getClip());
  if (state.fadingFrom === action) state.fadingFrom = null;
}

async function playClip(clip: Clip): Promise<void> {
  const token = ++state.loadToken;
  state.current = clip;
  state.folded = [];
  renderInfo();
  markCurrentRow();
  const buf = await clipBytes(clip);
  const gltf = await animLoader.parseAsync(buf, "");
  const vrm = state.vrm;
  const mixer = state.mixer;
  if (token !== state.loadToken || !vrm || !mixer) return;
  const vrmAnimation = (gltf.userData.vrmAnimations as VRMAnimation[] | undefined)?.[0];
  if (!vrmAnimation) throw new Error("no VRM animation in the file");
  state.folded = foldMissingBones(vrmAnimation, vrm);
  if ($<HTMLInputElement>("opt-front").checked) faceFront(vrmAnimation);
  const animClip = createVRMAnimationClip(vrmAnimation, vrm);
  placeHips(animClip, vrm, $<HTMLInputElement>("opt-inplace").checked);
  const pick = state.picks.picks[clip.id];
  state.loopIn = pick?.in ?? null;
  state.loopOut = pick?.out ?? null;
  const next = mixer.clipAction(animClip);
  next.setLoop(
    $<HTMLInputElement>("opt-loop").checked ? THREE.LoopRepeat : THREE.LoopOnce,
    Infinity,
  );
  next.clampWhenFinished = true;
  next.reset();
  if (state.loopIn != null) next.time = state.loopIn;
  next.play();
  const prev = state.action;
  if (prev) {
    next.crossFadeFrom(prev, 0.3, false);
    state.fadingFrom = prev;
    setTimeout(() => retire(prev), 400);
  }
  state.action = next;
  state.duration = animClip.duration;
  state.playing = true;
  $("play").textContent = "Pause";
  renderInfo();
}

function replayCurrent(): void {
  if (state.current) playClip(state.current).catch(showError);
}

// ---------- list ----------
const rating = (id: string) => state.picks.picks[id]?.rating ?? 0;
/** The category chosen with Use As, which export goes by, else the library's guess. */
const slotOf = (c: Clip) => state.picks.picks[c.id]?.slot ?? c.slot;

function filtered(): Clip[] {
  const view = $<HTMLSelectElement>("view").value;
  const slot = $<HTMLSelectElement>("slot").value;
  const source = $<HTMLSelectElement>("source").value;
  const q = $<HTMLInputElement>("search").value.trim().toLowerCase();
  const rows = state.clips.filter((c) => {
    if (view === "references" && !c.reference) return false;
    // The shortlists leave references out, unless their source is the one picked.
    const shortlisted = c.shortlist && (!c.reference || c.source === source);
    if ((view === "shortlist" || view === "unrated") && !shortlisted) return false;
    if (view === "unrated" && rating(c.id)) return false;
    if (view === "picked" && rating(c.id) < 3) return false;
    if (view === "rated" && !rating(c.id)) return false;
    if (slot && slotOf(c) !== slot) return false;
    if (source && c.source !== source) return false;
    if (
      q &&
      !`${c.id} ${c.name} ${c.description} ${slotOf(c)} ${JSON.stringify(c.tags)}`
        .toLowerCase()
        .includes(q)
    )
      return false;
    return true;
  });
  const sort = $<HTMLSelectElement>("sort").value;
  const bySlot = (c: Clip) => {
    const i = SLOTS.indexOf(slotOf(c) as Slot);
    return i < 0 ? 99 : i;
  };
  // ChatVRM's idle is the one laplace-persona already ships: audition it first.
  const first = (c: Clip) => (c.source === "chatvrm" ? 0 : 1);
  if (sort === "suggested")
    rows.sort(
      (a, b) => bySlot(a) - bySlot(b) || first(a) - first(b) || a.metrics.jitter - b.metrics.jitter,
    );
  else if (sort === "steady") rows.sort((a, b) => a.metrics.jitter - b.metrics.jitter);
  else if (sort === "short") rows.sort((a, b) => a.metrics.duration - b.metrics.duration);
  else rows.sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
  return rows.slice(0, 5000);
}

function badge(c: Clip): { text: string; cls: string } {
  const r = rating(c.id);
  if (r) return { text: RATING_LABEL[r] ?? "", cls: `r${r}` };
  if (c.reference) return { text: "Ref", cls: "ref" };
  return { text: slotLabel(slotOf(c)).split(" ")[0], cls: "" };
}

const rowMeta = (c: Clip) =>
  `${slotLabel(slotOf(c))} · ${sourceLabel(c)} ${c.reference ? "" : c.name} · ${c.metrics.duration}s · shake ${c.metrics.jitter}°`;

function renderList(): void {
  state.rows = filtered();
  const ol = $("rows");
  ol.textContent = "";
  const frag = document.createDocumentFragment();
  state.rows.forEach((c, i) => {
    const li = document.createElement("li");
    li.dataset.i = String(i);
    li.dataset.id = c.id;
    const b = badge(c);
    const span = document.createElement("span");
    span.className = `badge ${b.cls}`;
    span.textContent = b.text;
    const name = document.createElement("span");
    name.className = "name";
    name.textContent = c.description;
    const meta = document.createElement("span");
    meta.className = "meta";
    meta.textContent = rowMeta(c);
    li.append(span, name, meta);
    frag.append(li);
  });
  ol.append(frag);
  renderCounts();
  markCurrentRow();
}

/** Redraws a clip's row where it stands; it leaves the list only when the filters change. */
function refreshRow(c: Clip): void {
  const li = $("rows").querySelector(`li[data-id="${CSS.escape(c.id)}"]`);
  if (!li) return;
  const b = badge(c);
  const span = li.querySelector(".badge")!;
  span.className = `badge ${b.cls}`;
  span.textContent = b.text;
  li.querySelector(".meta")!.textContent = rowMeta(c);
}

/** The Slot menu: every category a clip is in, chosen or guessed, and the one selected now. */
function renderSlotFilter(): void {
  const select = $<HTMLSelectElement>("slot");
  const selected = select.value;
  const slots = SLOTS.filter((s) => s === selected || state.clips.some((c) => slotOf(c) === s));
  select.innerHTML = `<option value="">All Slots</option>${slots.map((s) => `<option value="${s}">${slotLabel(s)}</option>`).join("")}`;
  select.value = selected;
}

function renderCounts(): void {
  const kept = Object.values(state.picks.picks).filter((p) => (p.rating ?? 0) >= 3).length;
  const shortlist = state.clips.filter((c) => c.shortlist && !c.reference);
  const rated = shortlist.filter((c) => rating(c.id)).length;
  $("counts").textContent =
    `${state.rows.length} shown · shortlist ${rated}/${shortlist.length} rated · ${kept} kept`;
}

function markCurrentRow(): void {
  for (const li of $("rows").querySelectorAll("li.current")) li.classList.remove("current");
  if (!state.current) return;
  const li = $("rows").querySelector(`li[data-id="${CSS.escape(state.current.id)}"]`);
  if (li) {
    li.classList.add("current");
    li.scrollIntoView({ block: "nearest" });
  }
}

function move(delta: number): void {
  if (!state.rows.length) return;
  const i = state.current ? state.rows.findIndex((c) => c.id === state.current?.id) : -1;
  const next = state.rows[Math.max(0, Math.min(state.rows.length - 1, i + delta))];
  if (next && next !== state.current) playClip(next).catch(showError);
}

// ---------- info and picks ----------
function renderInfo(): void {
  const c = state.current;
  if (!c) return;
  $("clip-title").textContent = c.description;
  $("clip-sub").textContent =
    `${sourceLabel(c)} ${c.reference ? "" : c.name} · ${slotLabel(slotOf(c))} · ${c.license}`;
  $("reference-banner").hidden = !c.reference;
  const m = c.metrics;
  const rows: [string, string][] = [
    ["Id", c.id],
    ["Source", sourceLabel(c)],
    ["License", c.license],
    ["Length", `${m.duration} s`],
    ["Shake", `${m.jitter}° avg, ${m.jitterMax}° worst (${m.jitterBone})`],
    ["Speed", `${m.speed}°/s`],
    ["Loop seam", `${m.seamDeg}°${c.loopable ? " (tagged loopable)" : ""}`],
    ["Travel", `${m.maxTravel ?? "–"} hips heights, turns ${m.turnDeg ?? "–"}°`],
    ["Fingers", m.fingers ? "yes" : "no (the model's stay as modeled)"],
    ["Bones", `${m.bones}${m.upperChest ? ", upperChest" : ""}`],
  ];
  if (state.folded.length) rows.push(["Folded", `${state.folded.join(", ")} (the model lacks it)`]);
  if (c.reference && typeof c.tags.folder === "string") rows.push(["Folder", c.tags.folder]);
  const keywords = c.tags.keywords;
  if (Array.isArray(keywords) && keywords.length) rows.push(["Keywords", keywords.join(", ")]);
  const details = $("details");
  details.textContent = "";
  for (const [k, v] of rows) {
    const dt = document.createElement("dt");
    dt.textContent = k;
    const dd = document.createElement("dd");
    dd.textContent = v;
    details.append(dt, dd);
  }
  const flags = $("flags");
  flags.textContent = "";
  for (const f of c.flags) {
    const li = document.createElement("li");
    li.textContent = f;
    flags.append(li);
  }
  $("credit").textContent = c.credit || (c.authors.length ? `By ${c.authors.join(", ")}` : "");
  const pick = state.picks.picks[c.id] ?? {};
  for (const b of $("rating").querySelectorAll<HTMLButtonElement>("button")) {
    b.classList.toggle("on", Number(b.dataset.rating) === pick.rating);
    b.disabled = Boolean(c.reference) || c.source === "dropped";
  }
  $<HTMLSelectElement>("use-slot").value = pick.slot ?? c.slot;
  $<HTMLTextAreaElement>("note").value = pick.note ?? "";
  renderMarks();
}

function renderMarks(): void {
  const a = state.loopIn;
  const b = state.loopOut;
  $("marks").textContent =
    a == null && b == null
      ? "whole clip"
      : `${(a ?? 0).toFixed(1)}–${(b ?? state.duration).toFixed(1)} s`;
}

let saveTimer = 0;
function savePicks(): void {
  clearTimeout(saveTimer);
  $("saved").textContent = "Saving…";
  saveTimer = window.setTimeout(async () => {
    const body: Picks = {
      ...state.picks,
      updatedAt: new Date().toISOString(),
      model: $<HTMLSelectElement>("model").selectedOptions[0]?.textContent ?? "",
    };
    try {
      const res = await fetch("/api/picks", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      $("saved").textContent = res.ok
        ? `Saved to picks.json · ${new Date().toLocaleTimeString()}`
        : `Save failed: ${res.status}`;
    } catch (error) {
      // A restarting server refuses it, and Vite's client then reloads the page from picks.json.
      $("saved").textContent = `Save failed: ${(error as Error).message}`;
    }
  }, 300);
}

function updatePick(patch: Partial<Record<keyof ClipPick, unknown>>): void {
  const c = state.current;
  if (!c || c.source === "dropped") return;
  const pick: Record<string, unknown> = {
    ...(state.picks.picks[c.id] ?? {}),
    ...patch,
    at: new Date().toISOString(),
  };
  for (const k of Object.keys(pick))
    if (pick[k] === null || pick[k] === undefined || pick[k] === "") delete pick[k];
  if (pick.slot === c.slot) delete pick.slot;
  if (Object.keys(pick).filter((k) => k !== "at").length === 0) delete state.picks.picks[c.id];
  else state.picks.picks[c.id] = pick as ClipPick;
  savePicks();
}

function rate(r: number): void {
  const c = state.current;
  if (!c || c.reference || c.source === "dropped") return;
  updatePick({ rating: r || null });
  refreshRow(c);
  renderInfo();
  renderCounts();
  if (r && $<HTMLInputElement>("opt-advance").checked) move(1);
}

function showError(error: unknown): void {
  console.error(error);
  $("clip-sub").textContent = `Error: ${(error as Error).message ?? String(error)}`;
}

// ---------- controls ----------
function setPlaying(on: boolean): void {
  state.playing = on;
  // A paused mixer stops the clock that drives a crossfade: finish it so the pose shows in full.
  if (!on && state.action) {
    retire(state.fadingFrom);
    state.action.stopFading().setEffectiveWeight(1);
  }
  if (state.action) {
    state.action.paused = !on;
    if (on && !state.action.isRunning()) state.action.reset().play();
  }
  $("play").textContent = on ? "Pause" : "Play";
}

function markIn(): void {
  if (!state.action) return;
  state.loopIn = Number(state.action.time.toFixed(2));
  if (state.loopOut != null && state.loopOut <= state.loopIn) state.loopOut = null;
  updatePick({ in: state.loopIn, out: state.loopOut });
  renderMarks();
}
function markOut(): void {
  if (!state.action) return;
  state.loopOut = Number(state.action.time.toFixed(2));
  if (state.loopIn != null && state.loopIn >= state.loopOut) state.loopIn = null;
  updatePick({ in: state.loopIn, out: state.loopOut });
  renderMarks();
}
function clearMarks(): void {
  state.loopIn = null;
  state.loopOut = null;
  updatePick({ in: null, out: null });
  renderMarks();
}

async function dropFile(file: File): Promise<void> {
  const ext = file.name.split(".").pop()?.toLowerCase();
  if (ext === "vrm") {
    const token = ++state.modelToken;
    $("loading").textContent = "Loading the model…";
    await loadModel(await file.arrayBuffer(), token);
    return;
  }
  let bytes: Uint8Array;
  if (ext === "anim") bytes = unityAnimToVrma(await file.text()).vrma;
  else if (ext === "vrma") bytes = new Uint8Array(await file.arrayBuffer());
  else throw new Error(`${file.name}: drop a .vrma, a Unity .anim or a .vrm`);
  const id = `dropped:${file.name}`;
  state.dropped.set(id, bytes);
  const { measure } = await import("../metrics.ts");
  const clip: Clip = {
    id,
    source: "dropped",
    path: file.name,
    name: file.name,
    description: file.name,
    slot: "other",
    shortlist: false,
    license: "unknown",
    credit: "Dropped into the viewer; not in the library.",
    authors: [],
    sourceUrl: "",
    tags: {},
    loopable: false,
    flags:
      ext === "anim" ? ["converted from Unity muscles: close to what Unity plays, not exact"] : [],
    metrics: measure(readVrma(bytes)),
  };
  await playClip(clip);
}

function bindUi(): void {
  for (const id of ["view", "slot", "source", "sort"]) $(id).addEventListener("change", renderList);
  let searchTimer = 0;
  $("search").addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = window.setTimeout(renderList, 150);
  });
  $("rows").addEventListener("click", (e) => {
    const li = (e.target as HTMLElement).closest("li");
    const clip = li ? state.rows[Number(li.dataset.i)] : undefined;
    if (clip) playClip(clip).catch(showError);
  });
  $("model").addEventListener("change", () => {
    const i = Number($<HTMLSelectElement>("model").value);
    storage.set("model", String(i));
    loadModelFromServer(i).catch(showError);
  });
  $("play").addEventListener("click", () => setPlaying(!state.playing));
  $("restart").addEventListener("click", () => {
    if (!state.action) return;
    state.action.reset().play();
    if (state.loopIn != null) state.action.time = state.loopIn;
    setPlaying(true);
  });
  $("speed").addEventListener("change", () => {
    if (state.mixer) state.mixer.timeScale = Number($<HTMLSelectElement>("speed").value);
  });
  $("scrub").addEventListener("input", () => {
    if (!state.action || !state.mixer) return;
    state.action.time = (Number($<HTMLInputElement>("scrub").value) / 1000) * state.duration;
    setPlaying(false);
    state.mixer.update(0);
  });
  for (const k of ["full", "bust", "face"] as const)
    $(`cam-${k}`).addEventListener("click", () => setCamera(k));
  for (const b of $("rating").querySelectorAll<HTMLButtonElement>("button")) {
    b.addEventListener("click", () => rate(Number(b.dataset.rating)));
  }
  $("use-slot").addEventListener("change", () => {
    updatePick({ slot: $<HTMLSelectElement>("use-slot").value });
    if (state.current) refreshRow(state.current);
    renderInfo();
    renderSlotFilter();
  });
  $("note").addEventListener("change", () =>
    updatePick({ note: $<HTMLTextAreaElement>("note").value.trim() }),
  );
  $("mark-in").addEventListener("click", markIn);
  $("mark-out").addEventListener("click", markOut);
  $("mark-clear").addEventListener("click", clearMarks);
  $("opt-loop").addEventListener("change", () => {
    state.action?.setLoop(
      $<HTMLInputElement>("opt-loop").checked ? THREE.LoopRepeat : THREE.LoopOnce,
      Infinity,
    );
  });
  $("opt-inplace").addEventListener("change", replayCurrent);
  $("opt-front").addEventListener("change", replayCurrent);
  $("opt-eyes").addEventListener("change", () => {
    const lookAt = state.vrm?.lookAt;
    if (!lookAt) return;
    lookAt.target = $<HTMLInputElement>("opt-eyes").checked ? camera : undefined;
    if (!lookAt.target) lookAt.reset();
  });
  // Hand the keyboard back to the shortcuts once a menu, checkbox or slider has done its job.
  for (const el of document.querySelectorAll("select, input[type=checkbox], input[type=range]")) {
    el.addEventListener("change", () => (el as HTMLElement).blur());
  }

  window.addEventListener("keydown", (e) => {
    const active = document.activeElement as HTMLInputElement | null;
    const typing =
      /INPUT|TEXTAREA|SELECT/.test(active?.tagName ?? "") &&
      !["checkbox", "range"].includes(active?.type ?? "");
    if (typing) {
      if (e.key === "Escape") active?.blur();
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key;
    const keys: Record<string, () => void> = {
      j: () => move(1),
      ArrowDown: () => move(1),
      k: () => move(-1),
      ArrowUp: () => move(-1),
      " ": () => setPlaying(!state.playing),
      r: () => $("restart").click(),
      l: () => $("opt-loop").click(),
      p: () => $("opt-inplace").click(),
      i: markIn,
      o: markOut,
      c: clearMarks,
      f: () => setCamera("full"),
      b: () => setCamera("bust"),
      v: () => setCamera("face"),
      "/": () => $("search").focus(),
      n: () => $("note").focus(),
    };
    if (keys[k]) {
      e.preventDefault();
      keys[k]();
    } else if (k >= "0" && k <= "4") rate(Number(k));
    else if (k === "[" || k === "]") {
      const s = $<HTMLSelectElement>("speed");
      s.selectedIndex = Math.max(
        0,
        Math.min(s.options.length - 1, s.selectedIndex + (k === "]" ? 1 : -1)),
      );
      s.dispatchEvent(new Event("change"));
    }
  });

  const wrap = $("stage-wrap");
  wrap.addEventListener("dragover", (e) => {
    e.preventDefault();
    $("drop-hint").hidden = false;
  });
  wrap.addEventListener("dragleave", () => {
    $("drop-hint").hidden = true;
  });
  wrap.addEventListener("drop", (e) => {
    e.preventDefault();
    $("drop-hint").hidden = true;
    const file = e.dataTransfer?.files[0];
    if (file) dropFile(file).catch(showError);
  });
}

// ---------- frame loop ----------
const timer = new THREE.Timer();
const blink = { next: 2, t: -1 };
const hipsPos = new THREE.Vector3();
function frame(): void {
  requestAnimationFrame(frame);
  resize();
  timer.update();
  const dt = Math.min(timer.getDelta(), 0.1);
  const vrm = state.vrm;
  if (vrm) {
    if (state.mixer && state.playing) state.mixer.update(dt);
    const a = state.action;
    if (a) {
      const end = state.loopOut ?? state.duration;
      const start = state.loopIn ?? 0;
      const trimmed = state.loopOut != null || state.loopIn != null;
      if (
        $<HTMLInputElement>("opt-loop").checked &&
        trimmed &&
        (a.time >= end - 1e-3 || a.time < start)
      )
        a.time = start;
      if (document.activeElement !== $("scrub")) {
        $<HTMLInputElement>("scrub").value = String(
          Math.round((a.time / Math.max(1e-6, state.duration)) * 1000),
        );
      }
      $("time").textContent = `${a.time.toFixed(1)} / ${state.duration.toFixed(1)} s`;
    }
    if ($<HTMLInputElement>("opt-blink").checked && vrm.expressionManager) {
      blink.next -= dt;
      if (blink.next <= 0 && blink.t < 0) blink.t = 0;
      if (blink.t >= 0) {
        blink.t += dt;
        const v = blink.t < 0.06 ? blink.t / 0.06 : Math.max(0, 1 - (blink.t - 0.06) / 0.08);
        vrm.expressionManager.setValue("blink", v);
        if (blink.t > 0.14) {
          blink.t = -1;
          blink.next = 2 + Math.random() * 4;
        }
      }
    }
    vrm.update(dt);
    // Follow her when a clip travels.
    const hips = vrm.humanoid.getNormalizedBoneNode("hips");
    if (hips) {
      hips.getWorldPosition(hipsPos);
      const k = Math.min(1, dt * 3);
      const dx = (hipsPos.x - controls.target.x) * k;
      const dz = (hipsPos.z - controls.target.z) * k;
      controls.target.x += dx;
      controls.target.z += dz;
      camera.position.x += dx;
      camera.position.z += dz;
      shadow.position.x = hipsPos.x;
      shadow.position.z = hipsPos.z;
    }
  }
  controls.update();
  renderer.render(scene, camera);
}

// ---------- boot ----------
async function boot(): Promise<void> {
  bindUi();
  frame();
  const [serverState, lib, picks] = await Promise.all([
    fetch("/api/state").then(
      (r) => r.json() as Promise<{ models: { index: number; persona: string; name: string }[] }>,
    ),
    fetch("/api/library").then((r) => r.json() as Promise<{ clips: Clip[] }>),
    fetch("/api/picks").then((r) => r.json() as Promise<Picks>),
  ]);
  state.clips = lib.clips;
  state.picks = picks.picks ? picks : { version: 1, picks: {} };
  renderSlotFilter();
  $("use-slot").innerHTML = SLOTS.map((s) => `<option value="${s}">${slotLabel(s)}</option>`).join(
    "",
  );
  const sources = [...new Set(lib.clips.map((c) => c.source))];
  const sourceSelect = $<HTMLSelectElement>("source");
  sourceSelect.innerHTML = `<option value="">All Sources</option>`;
  for (const s of sources) {
    const clip = lib.clips.find((c) => c.source === s)!;
    sourceSelect.add(new Option(sourceLabel(clip), s));
  }
  const modelSelect = $<HTMLSelectElement>("model");
  for (const m of serverState.models)
    modelSelect.add(new Option(m.persona ? `${m.name} · ${m.persona}` : m.name, String(m.index)));
  renderList();
  if (!serverState.models.length) {
    $("loading").textContent =
      "No .vrm in the data home: drop one here, or start with --vrm <file>.";
    return;
  }
  const saved = Number(storage.get("model") ?? 0);
  const index = serverState.models.some((m) => m.index === saved) ? saved : 0;
  modelSelect.value = String(index);
  const firstClip = state.rows.find((c) => !rating(c.id)) ?? state.rows[0];
  state.current = firstClip ?? null;
  await loadModelFromServer(index);
}

// For scripted checks (a headless browser driving the page).
Object.assign(window, { motionViewer: { camera, controls, state, setCamera } });

boot().catch((error: unknown) => {
  console.error(error);
  $("loading").textContent = `Failed: ${(error as Error).message ?? String(error)}`;
});
