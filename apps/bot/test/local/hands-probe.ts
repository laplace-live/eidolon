// A live Skydive session on a drawn screen, through the hands' own session: signs in with ChatGPT
// on a temp data home, opens Chrome on a page whose "screen" is a canvas (a Settings window, or a
// note), asks Skydive one thing, typed or spoken, and logs every data-channel message both ways.
// Nothing on this computer is clicked: each action only redraws the canvas, as if it had landed.
// Spends the plan's Skydive quota.
//
//   EIDOLON_HOME=<temp> node apps/bot/test/local/hands-probe.ts [--scene settings|notes]
//     [--note "<text in it>"] [--say "<request>"] [--voice] [--model sd-fast|sd-ultrafast]
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { dataHome, envOptional } from "@eidolon/config";
import { chromium, type Page } from "playwright-core";
import type { HandsModel, HandsView } from "../../src/local/api.ts";
import { ChatGptAuth } from "../../src/local/chatgpt.ts";
import type { HandsAction } from "../../src/local/hands/commands.ts";
import { type ActionResult, DryHands } from "../../src/local/hands/executor.ts";
import { HandsSession } from "../../src/local/hands/session.ts";
import { SKYDIVE_CHANNEL } from "../../src/local/hands/skydive.ts";

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
};
const model = (flag("--model") ?? "sd-fast") as HandsModel;
const scene = flag("--scene") ?? "settings";
const voice = args.includes("--voice");
const instruction = flag("--say") ?? "Turn on Dark Mode.";
const LOG = join(dataHome(), "hands-probe.jsonl");
const SESSION_MS = 45 * 1000;

function log(entry: Record<string, unknown>): void {
  appendFileSync(LOG, `${JSON.stringify({ at: Date.now(), ...entry })}\n`);
}

const PAGE = `<!doctype html><meta charset="utf-8"><title>probe</title><body style="margin:0">
<canvas id="screen" width="1280" height="800"></canvas>
<script>
const W = 1280, H = 800;
const ui = { dark: false, name: "", focus: null, cursor: { x: W / 2, y: H / 2 } };
const TOGGLE = { x: 860, y: 248, w: 64, h: 34 };
const NAME = { x: 440, y: 392, w: 420, h: 38 };
const DONE = { x: 900, y: 572, w: 110, h: 38 };
const canvas = document.getElementById("screen");
const g = canvas.getContext("2d");
function inside(r, x, y) { return x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h; }
const scene = new URLSearchParams(location.search).get("scene") ?? "settings";
const NOTE = { x: 300, y: 200, w: 680, h: 300 };
const SAVE = { x: 860, y: 540, w: 120, h: 38 };
ui.note = new URLSearchParams(location.search).get("note") ?? "";
function drawNotes() {
  g.fillStyle = "#6b4f9e"; g.fillRect(0, 0, W, H);
  g.fillStyle = "rgba(240,240,240,0.92)"; g.fillRect(0, 0, W, 28);
  g.fillStyle = "#111"; g.font = "bold 15px -apple-system, Helvetica"; g.fillText("Notes", 46, 19);
  g.font = "15px -apple-system, Helvetica"; g.fillText("File   Edit   Format   View   Window   Help", 110, 19);
  g.fillText(new Date().toLocaleTimeString(), W - 110, 19);
  g.fillStyle = "#fffef5"; g.fillRect(260, 120, 760, 480);
  g.fillStyle = "#f0e6b4"; g.fillRect(260, 120, 760, 40);
  g.fillStyle = "#1d1d1f"; g.font = "bold 17px -apple-system, Helvetica"; g.fillText("New Note", 590, 146);
  g.fillStyle = "#fff"; g.fillRect(NOTE.x, NOTE.y, NOTE.w, NOTE.h);
  g.strokeStyle = ui.focus === "note" ? "#0a84ff" : "#d1d1d6"; g.lineWidth = 2; g.strokeRect(NOTE.x, NOTE.y, NOTE.w, NOTE.h);
  g.fillStyle = "#1d1d1f"; g.font = "18px -apple-system, Helvetica";
  g.fillText(ui.note + (ui.focus === "note" && Date.now() % 1000 < 500 ? "|" : ""), NOTE.x + 14, NOTE.y + 32);
  if (ui.note === "" && ui.focus !== "note") { g.fillStyle = "#aeaeb2"; g.fillText("Write something…", NOTE.x + 14, NOTE.y + 32); }
  g.fillStyle = ui.saved ? "#34c759" : "#0a84ff"; g.beginPath(); g.roundRect(SAVE.x, SAVE.y, SAVE.w, SAVE.h, 8); g.fill();
  g.fillStyle = "#fff"; g.font = "16px -apple-system, Helvetica"; g.fillText(ui.saved ? "Saved" : "Save", SAVE.x + 40, SAVE.y + 25);
}
function draw() {
  if (scene === "notes") { drawNotes(); drawCursor(); return; }
  const dark = ui.dark;
  g.fillStyle = "#3b6ea8"; g.fillRect(0, 0, W, H);
  g.fillStyle = "rgba(240,240,240,0.92)"; g.fillRect(0, 0, W, 28);
  g.fillStyle = "#111"; g.font = "bold 15px -apple-system, Helvetica"; g.fillText("Settings", 46, 19);
  g.font = "15px -apple-system, Helvetica"; g.fillText("File   Edit   View   Window   Help", 130, 19);
  g.fillText(new Date().toLocaleTimeString(), W - 110, 19);
  const bg = dark ? "#1e1e1e" : "#f5f5f7", fg = dark ? "#f2f2f2" : "#1d1d1f";
  g.fillStyle = bg; g.fillRect(240, 110, 800, 520);
  g.fillStyle = dark ? "#2c2c2e" : "#e5e5ea"; g.fillRect(240, 110, 800, 40);
  g.fillStyle = fg; g.font = "bold 17px -apple-system, Helvetica"; g.fillText("Appearance", 590, 136);
  g.font = "16px -apple-system, Helvetica";
  g.fillText("Dark Mode", 300, 270);
  g.fillStyle = dark ? "#0a84ff" : "#c7c7cc";
  g.beginPath(); g.roundRect(TOGGLE.x, TOGGLE.y, TOGGLE.w, TOGGLE.h, 17); g.fill();
  g.fillStyle = "#fff"; g.beginPath();
  g.arc(dark ? TOGGLE.x + TOGGLE.w - 17 : TOGGLE.x + 17, TOGGLE.y + 17, 14, 0, Math.PI * 2); g.fill();
  g.fillStyle = fg; g.fillText("Name", 300, 417);
  g.fillStyle = dark ? "#3a3a3c" : "#fff"; g.fillRect(NAME.x, NAME.y, NAME.w, NAME.h);
  g.strokeStyle = ui.focus === "name" ? "#0a84ff" : "#c7c7cc"; g.lineWidth = 2; g.strokeRect(NAME.x, NAME.y, NAME.w, NAME.h);
  g.fillStyle = fg; g.fillText(ui.name + (ui.focus === "name" && Date.now() % 1000 < 500 ? "|" : ""), NAME.x + 10, NAME.y + 25);
  g.fillStyle = "#0a84ff"; g.beginPath(); g.roundRect(DONE.x, DONE.y, DONE.w, DONE.h, 8); g.fill();
  g.fillStyle = "#fff"; g.fillText("Done", DONE.x + 36, DONE.y + 25);
  drawCursor();
}
function drawCursor() {
  g.fillStyle = "#000"; g.beginPath(); g.moveTo(ui.cursor.x, ui.cursor.y);
  g.lineTo(ui.cursor.x, ui.cursor.y + 18); g.lineTo(ui.cursor.x + 12, ui.cursor.y + 13); g.closePath(); g.fill();
}
setInterval(draw, 100);
draw();
window.applyAction = (a) => {
  if (a.kind === "move") ui.cursor = a.to;
  if (a.kind === "click") {
    ui.cursor = a.at;
    const { x, y } = ui.cursor;
    if (scene === "notes") {
      ui.focus = inside(NOTE, x, y) ? "note" : null;
      if (inside(SAVE, x, y)) ui.saved = true;
    } else {
      if (inside(TOGGLE, x, y)) ui.dark = !ui.dark;
      ui.focus = inside(NAME, x, y) ? "name" : null;
      if (inside(DONE, x, y)) ui.done = true;
    }
  }
  if (a.kind === "text") {
    if (ui.focus === "name") ui.name += a.text;
    if (ui.focus === "note") ui.note += a.text;
  }
  draw();
  return { ...ui.cursor, dark: ui.dark, name: ui.name, note: ui.note, saved: !!ui.saved, done: !!ui.done, focus: ui.focus };
};
window.openPeer = async () => {
  const stream = canvas.captureStream(15);
  const video = stream.getVideoTracks()[0];
  video.contentHint = "detail";
  const ctx = new AudioContext();
  const dest = ctx.createMediaStreamDestination();
  const osc = ctx.createOscillator(); const gain = ctx.createGain(); gain.gain.value = 0;
  osc.connect(gain).connect(dest); osc.start();
  window.speak = async () => {
    const data = await (await fetch("/speech.wav")).arrayBuffer();
    const buffer = await ctx.decodeAudioData(data);
    const source = ctx.createBufferSource(); source.buffer = buffer; source.connect(dest); source.start();
    return buffer.duration;
  };
  const pc = new RTCPeerConnection();
  window.pc = pc;
  pc.addTransceiver(dest.stream.getAudioTracks()[0], { direction: "sendrecv" });
  const sending = pc.addTransceiver(video, { direction: "sendrecv", streams: [stream] });
  const codecs = RTCRtpSender.getCapabilities("video").codecs;
  const h264 = codecs.filter((c) => c.mimeType === "video/H264");
  const best = h264.filter((c) => /packetization-mode=1/.test(c.sdpFmtpLine ?? "") && /profile-level-id=42e01f/.test(c.sdpFmtpLine ?? ""));
  sending.setCodecPreferences([...best, ...h264.filter((c) => !best.includes(c))]);
  const params = sending.sender.getParameters();
  params.degradationPreference = "maintain-resolution";
  await sending.sender.setParameters(params).catch(() => {});
  const dc = pc.createDataChannel("${SKYDIVE_CHANNEL}", { ordered: true });
  window.dc = dc;
  dc.onmessage = (e) => window.fromSkydive(typeof e.data === "string" ? e.data : "[binary]");
  dc.onopen = () => window.peerEvent("datachannel open");
  dc.onclose = () => window.peerEvent("datachannel closed");
  pc.onconnectionstatechange = () => window.peerEvent("connection " + pc.connectionState);
  pc.ontrack = (e) => window.peerEvent("remote track " + e.track.kind);
  await pc.setLocalDescription(await pc.createOffer());
  await new Promise((resolve) => {
    if (pc.iceGatheringState === "complete") return resolve();
    pc.addEventListener("icegatheringstatechange", () => pc.iceGatheringState === "complete" && resolve());
    setTimeout(resolve, 5000);
  });
  return { sdp: pc.localDescription.sdp, h264: h264.map((c) => c.sdpFmtpLine) };
};
window.answer = (sdp) => window.pc.setRemoteDescription({ type: "answer", sdp });
window.toSkydive = (text) => window.dc.send(text);
window.videoStats = async () => {
  const out = [];
  (await window.pc.getStats()).forEach((s) => {
    if (s.type === "outbound-rtp" && s.kind === "video") out.push({ w: s.frameWidth, h: s.frameHeight, fps: s.framesPerSecond, sent: s.framesSent, codec: s.codecId, limit: s.qualityLimitationReason });
    if (s.type === "candidate-pair" && s.nominated) out.push({ pair: s.state, rtt: s.currentRoundTripTime });
  });
  return out;
};
</script>`;

async function signIn(auth: ChatGptAuth): Promise<void> {
  if (auth.status().account !== null) return;
  const status = await auth.start();
  if (status.signIn.state !== "waiting") throw new Error("The sign-in didn't start");
  console.log(`SIGN-IN ${status.signIn.url}`);
  writeFileSync(join(dataHome(), "sign-in-url.txt"), status.signIn.url);
  for (let waited = 0; waited < 10 * 60 * 1000; waited += 1000) {
    const now = auth.status();
    if (now.account !== null) {
      console.log(`SIGNED-IN plan=${now.account.plan}`);
      return;
    }
    if (now.signIn.state === "failed") throw new Error(`Sign-in failed: ${now.signIn.reason}`);
    await delay(1000);
  }
  throw new Error("Sign-in timed out");
}

/** Hands on the canvas: each action redraws it, in frame pixels, which are the canvas's. */
class CanvasHands extends DryHands {
  readonly #page: Page;

  constructor(page: Page) {
    super(() => {});
    this.#page = page;
  }

  override async run(action: HandsAction): Promise<ActionResult> {
    const view = await this.#page.evaluate(
      (a) => (window as unknown as { applyAction(a: unknown): unknown }).applyAction(a),
      action,
    );
    log({ dir: "applied", action, view });
    console.log(`APPLIED ${JSON.stringify(action)} -> ${JSON.stringify(view)}`);
    return super.run(action);
  }
}

async function main(): Promise<void> {
  const auth = new ChatGptAuth();
  await signIn(auth);
  const speech = join(dataHome(), "speech.wav");
  if (voice) {
    const aiff = join(dataHome(), "speech.aiff");
    execFileSync("/usr/bin/say", ["-o", aiff, instruction]);
    execFileSync("/usr/bin/afconvert", ["-f", "WAVE", "-d", "LEI16@24000", aiff, speech]);
  }
  const site = createServer((request, response) => {
    if (request.url === "/speech.wav") {
      response.writeHead(200, { "content-type": "audio/wav" }).end(readFileSync(speech));
      return;
    }
    response.writeHead(200, { "content-type": "text/html" }).end(PAGE);
  });
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  const address = site.address();
  if (address === null || typeof address === "string") throw new Error("No port");
  const chrome =
    envOptional("EIDOLON_CHROME") ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  const browser = await chromium.launch({
    executablePath: chrome,
    headless: envOptional("PROBE_HEADFUL") === undefined,
    args: ["--window-position=-2400,-2400", "--autoplay-policy=no-user-gesture-required"],
  });
  const page = await browser.newPage();
  const received: string[] = [];
  await page.exposeFunction("peerEvent", (text: string) => {
    console.log(`PEER ${text}`);
    log({ dir: "peer", text });
  });
  await page.exposeFunction("fromSkydive", (text: string) => {
    log({ dir: "in", text });
    console.log(`IN ${text.slice(0, 400)}`);
    received.push(text);
  });
  page.on("console", (message) => log({ dir: "console", text: message.text() }));
  const note = encodeURIComponent(flag("--note") ?? "");
  await page.goto(`http://127.0.0.1:${address.port}/?scene=${scene}&note=${note}`);
  const view: HandsView = {
    frame: { width: 1280, height: 800 },
    display: { x: 0, y: 0, width: 1280, height: 800 },
  };
  const hands = new HandsSession({ auth, executor: new CanvasHands(page) });
  const offer = (await page.evaluate("window.openPeer()")) as { sdp: string; h264: string[] };
  log({ dir: "offer", sdp: offer.sdp, h264: offer.h264 });
  console.log(`OFFER h264=${offer.h264.length} bytes=${offer.sdp.length}`);
  const answer = await hands.open(offer.sdp, model);
  log({ dir: "answer", sdp: answer });
  await page.evaluate(
    (sdp) => (window as unknown as { answer(s: string): Promise<void> }).answer(sdp),
    answer,
  );
  const started = Date.now();
  let asked = false;
  let statsAt = 0;
  while (Date.now() - started < SESSION_MS) {
    if (Date.now() - statsAt > 5000) {
      statsAt = Date.now();
      const stats = await page.evaluate("window.videoStats()");
      log({ dir: "stats", stats });
      console.log(`STATS ${JSON.stringify(stats)}`);
    }
    let instruct: string | undefined;
    if (!asked && hands.state().phase === "open") {
      asked = true;
      await delay(1500);
      if (voice) {
        const seconds = await page.evaluate("window.speak()");
        log({ dir: "spoke", instruction, seconds });
        console.log(`SPOKE ${instruction} (${seconds}s)`);
      } else {
        instruct = instruction;
      }
    }
    if (received.length === 0 && instruct === undefined) {
      const turn = hands.state().turn;
      if (asked && turn !== null && turn.outcome !== null) break;
      await delay(20);
      continue;
    }
    const exchanged = await hands.exchange({ received: received.splice(0), view, instruct });
    for (const text of exchanged.send) {
      log({ dir: "out", text });
      console.log(`OUT ${text.slice(0, 300)}`);
      await page.evaluate(
        (t) => (window as unknown as { toSkydive(s: string): void }).toSkydive(t),
        text,
      );
    }
  }
  const turn = hands.state().turn;
  log({ dir: "done", turn });
  console.log(`DONE ${JSON.stringify(turn)}`);
  hands.close();
  await page.screenshot({ path: join(dataHome(), "hands-probe.png") });
  await browser.close();
  site.close();
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    console.error(
      `FAILED ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
    );
    log({ dir: "failed", error: String(error) });
    process.exit(1);
  },
);
