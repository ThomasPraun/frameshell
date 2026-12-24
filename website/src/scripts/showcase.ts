/*
 * One chat that improves one video. Each turn types its request, answers, and plays that version of
 * the film, a real render; the timeline below shows that version's tracks. It waits for a click, so
 * the film can play with sound. The last turn shows the film going into its project folder: CSS
 * animations whose time is the film's, so pausing or seeking moves both. The folder below opens one
 * file after another while on screen, until the visitor picks one.
 *
 * One <video> plays every version: Safari lets an element keep its sound only when the click that
 * started it was on that same element.
 */

interface Clip {
  from: number;
  to: number;
  text: string;
}
interface Lane {
  kind: "video" | "audio" | "subtitles" | "generated";
  name: string;
  clips: Clip[];
}
interface Step {
  src: string;
  seconds: number;
  /** Part of the render the chat plays; a version picked by hand plays whole. */
  play: [number, number];
  lanes: Lane[];
}

const RAW = "/media/podcast.mp4";
// The untouched clip plays until the silence after her question is noticeable, then the chat starts.
const RAW_UNTIL = 3;
const TYPE_MS = 24;
const SEND_MS = 350;
const REPLY_MS = 900;
const NEXT_MS = 700;
const FILE_MS = 4200;

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const clock = (s: number) => `0:${String(Math.floor(s)).padStart(2, "0")}`;

export function startShowcase(): void {
  const root = document.querySelector<HTMLElement>("[data-showcase]");
  if (!root) return;
  const ref = <T extends Element = HTMLElement>(name: string) => root.querySelector<T>(`[data-ref="${name}"]`)!;
  const { steps, total } = JSON.parse(root.dataset.plan!) as { steps: Step[]; total: number };
  const names = JSON.parse(ref<HTMLTemplateElement>("lane-names").innerHTML) as Record<string, string>;
  const video = ref<HTMLVideoElement>("video");
  const short = ref<HTMLVideoElement>("short");
  const hold = ref<HTMLCanvasElement>("hold");
  const frame = ref("frame");
  const outputs = ref("outputs");
  const start = ref<HTMLButtonElement>("start");
  const play = ref<HTMLButtonElement>("play");
  const sound = ref<HTMLButtonElement>("sound");
  const compare = ref<HTMLButtonElement>("compare");
  const log = ref("log");
  const typed = ref("typed");
  const turns = [...log.querySelectorAll<HTMLElement>("[data-turn]")];
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  // The last two turns: the short with its thumbnail, then the finished film going into the folder.
  const TOUR = steps.length - 1;
  const OUT = TOUR - 1;

  // A picked version or a skipped turn cancels the running one: every await checks its own run number.
  let run = 0;
  let step = -1;
  let until = RAW_UNTIL;
  let ended: (() => void) | null = null;
  const files = new Map<string, Promise<string>>();

  root.classList.add("live");

  // --- film ---

  const active = () => (outputs.hidden ? video : short);

  /** The file as a blob, so a switch is instant and seeking works on hosts without Range requests. */
  function load(src: string): Promise<string> {
    let file = files.get(src);
    if (!file) {
      file = fetch(src)
        .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(String(r.status)))))
        .then((blob) => URL.createObjectURL(blob))
        .catch(() => src);
      files.set(src, file);
    }
    return file;
  }

  /** Keeps the last picture on screen while the element loads another file. */
  function freeze() {
    if (video.readyState < 2) return;
    hold.width = video.videoWidth;
    hold.height = video.videoHeight;
    hold.getContext("2d")?.drawImage(video, 0, 0);
    hold.hidden = false;
  }

  async function show(src: string, from: number, to: number, own: number, el = video): Promise<void> {
    const url = await load(src);
    if (own !== run) return;
    if (el === video) freeze();
    if (el.src !== url) el.src = url;
    el.currentTime = from;
    until = to;
    if (still) {
      hold.hidden = true;
      return;
    }
    await new Promise<void>((done) => {
      ended = done;
      el.play().catch((error: DOMException) => {
        if (error.name !== "NotAllowedError" || el.muted) return;
        silence();
        el.play().catch(() => done());
      });
    });
  }

  function stopInTime() {
    const el = active();
    if (el.paused || el.ended || el.currentTime < until - 0.02) return;
    el.pause();
    finish();
  }

  function finish() {
    const done = ended;
    ended = null;
    done?.();
  }

  /** The browser refused sound: play silent until the visitor's next click. */
  let refused = false;
  function silence() {
    mute(true);
    refused = true;
  }

  function mute(on: boolean) {
    refused = false;
    video.muted = short.muted = on;
    sound.classList.toggle("off", on);
    sound.setAttribute("aria-label", (on ? sound.dataset.on : sound.dataset.off)!);
  }

  for (const el of [video, short]) {
    el.addEventListener("playing", () => (hold.hidden = true));
    el.addEventListener("seeked", () => {
      if (el.paused) hold.hidden = true;
    });
    for (const event of ["play", "pause"]) {
      el.addEventListener(event, () => {
        const on = !active().paused;
        play.classList.toggle("on", on);
        play.setAttribute("aria-label", (on ? play.dataset.pause : play.dataset.play)!);
      });
    }
    el.addEventListener("ended", finish);
    // A page in the background gets few animation frames, so the end is also checked here.
    el.addEventListener("timeupdate", stopInTime);
  }

  // --- chat ---

  function reach(i: number, answered: boolean) {
    turns.forEach((turn, n) => {
      turn.classList.toggle("sent", n <= i);
      turn.classList.toggle("answered", n < i || (n === i && answered));
      turn.classList.toggle("now", n === i);
    });
    log.scrollTo({ top: log.scrollHeight, behavior: still ? "auto" : "smooth" });
  }

  function idle() {
    typed.textContent = typed.dataset.idle!;
    typed.classList.remove("typing");
  }

  async function type(text: string, own: number) {
    typed.classList.add("typing");
    if (!still) {
      for (let n = 1; n <= text.length; n++) {
        typed.textContent = text.slice(0, n);
        await wait(TYPE_MS);
        if (own !== run) return;
      }
      await wait(SEND_MS);
      if (own !== run) return;
    }
    idle();
  }

  function apply(i: number) {
    step = i;
    outputs.hidden = i !== OUT;
    if (i === OUT) hold.hidden = true;
    frame.classList.toggle("tour", i === TOUR);
    compare.hidden = i >= OUT || i < 0;
    compare.setAttribute("aria-pressed", "false");
    compare.textContent = compare.dataset.before!;
    drawLanes(i < 0 ? null : steps[i].lanes);
  }

  async function chat(from: number, own: number) {
    for (let i = from; i < steps.length; i++) {
      const s = steps[i];
      load(s.src);
      await type(turns[i].querySelector(".sc-ask")!.textContent!, own);
      if (own !== run) return;
      reach(i, false);
      if (!still) await wait(REPLY_MS);
      if (own !== run) return;
      reach(i, true);
      freeze();
      apply(i);
      await show(s.src, s.play[0], s.play[1], own, i === OUT ? short : video);
      if (own !== run) return;
      if (!still) await wait(NEXT_MS);
      if (own !== run) return;
    }
  }

  function begin() {
    start.hidden = true;
    const own = ++run;
    // Inside the click: this is what lets both elements play with sound later.
    short.play().then(() => short.pause(), () => {});
    apply(-1);
    until = RAW_UNTIL;
    if (still) {
      reach(TOUR, true);
      turns.forEach((turn, n) => turn.classList.toggle("now", n === OUT - 1));
      apply(OUT - 1);
      void show(steps[OUT - 1].src, 0, steps[OUT - 1].seconds, own);
      return;
    }
    ended = () => void chat(0, own);
    video.play().catch(() => {
      silence();
      video.play().catch(finish);
    });
  }

  /** Plays one version whole; the chat goes on from there when it was the newest. */
  async function pick(i: number) {
    start.hidden = true;
    const own = ++run;
    ended = null;
    video.pause();
    short.pause();
    idle();
    const newest = turns.filter((turn) => turn.classList.contains("sent")).length - 1;
    turns.forEach((turn, n) => turn.classList.toggle("now", n === i));
    if (i >= newest) reach(i, true);
    freeze();
    apply(i);
    // Without motion the tour is its last picture: the film open in the app, its folder beside it.
    await show(steps[i].src, still && i === TOUR ? steps[i].seconds - 0.1 : 0, steps[i].seconds, own, i === OUT ? short : video);
    if (own === run && i >= newest && i < TOUR && !still) void chat(i + 1, own);
  }

  // --- timeline ---

  const lanesBox = ref("lanes");
  const namesBox = ref("names");
  const head = ref("head");
  const rows = new Map<string, { lane: HTMLElement; name: HTMLElement }>();
  const every = new Map<string, Lane>();
  for (const s of steps) for (const lane of s.lanes) if (!every.has(lane.name)) every.set(lane.name, lane);
  // Every track the film will ever have has its row from the start, so the panel never changes height.
  const order = Object.keys(names);
  for (const lane of [...every.values()].sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name))) {
    const row = document.createElement("div");
    row.className = `sc-lane ${lane.kind}`;
    const name = document.createElement("span");
    name.textContent = names[lane.name] ?? lane.name;
    lanesBox.append(row);
    namesBox.append(name);
    rows.set(lane.name, { lane: row, name });
  }

  const RAW_LANES: Lane[] = [{ kind: "video", name: "video", clips: [{ from: 0, to: 9.417, text: "podcast-ep12.mp4" }] }];

  function drawLanes(lanes: Lane[] | null) {
    const shown = new Map((lanes ?? RAW_LANES).map((lane) => [lane.name, lane]));
    for (const [key, row] of rows) {
      const clips = shown.get(key)?.clips ?? [];
      row.name.classList.toggle("on", clips.length > 0);
      while (row.lane.children.length > clips.length) row.lane.lastElementChild!.remove();
      clips.forEach((clip, i) => {
        const el = (row.lane.children[i] as HTMLElement | undefined) ?? row.lane.appendChild(document.createElement("span"));
        el.style.left = `${(clip.from / total) * 100}%`;
        el.style.width = `${((clip.to - clip.from) / total) * 100}%`;
        el.textContent = clip.text;
      });
    }
  }

  lanesBox.addEventListener("click", (e) => {
    const box = lanesBox.getBoundingClientRect();
    const el = active();
    if (start.hidden && el.duration) el.currentTime = Math.min(el.duration - 0.05, ((e.clientX - box.left) / box.width) * total);
  });

  // --- controls ---

  root.addEventListener(
    "click",
    (e) => {
      if (refused && !sound.contains(e.target as Node)) mute(false);
    },
    true,
  );
  start.addEventListener("click", begin);
  play.addEventListener("click", () => {
    const el = active();
    if (!start.hidden) begin();
    else if (!el.paused) el.pause();
    else {
      if (el.ended || el.currentTime >= until - 0.05) {
        el.currentTime = 0;
        until = el.duration;
      }
      void el.play();
    }
  });
  sound.addEventListener("click", () => mute(!video.muted));
  compare.addEventListener("click", () => {
    const own = ++run;
    const original = compare.getAttribute("aria-pressed") !== "true";
    ended = null;
    idle();
    compare.setAttribute("aria-pressed", String(original));
    compare.textContent = (original ? compare.dataset.after : compare.dataset.before)!;
    drawLanes(original ? null : steps[step].lanes);
    void show(original ? RAW : steps[step].src, 0, original ? 9.4 : steps[step].seconds, own);
  });
  log.addEventListener("click", (e) => {
    const button = (e.target as Element).closest<HTMLElement>("[data-pick]");
    if (button) void pick(Number(button.dataset.pick));
  });

  const clockText = ref("clock");
  (function tick() {
    requestAnimationFrame(tick);
    const el = active();
    stopInTime();
    if (step === TOUR)
      for (const animation of frame.getAnimations({ subtree: true })) {
        animation.pause();
        animation.currentTime = el.currentTime * 1000;
      }
    head.style.left = `${Math.min(100, (el.currentTime / total) * 100)}%`;
    const text = clock(el.currentTime);
    if (clockText.textContent !== text) clockText.textContent = text;
  })();

  drawLanes(null);

  // --- project folder ---

  const tabs = [...root.querySelectorAll<HTMLElement>("[data-file]")];
  const peeks = [...root.querySelectorAll<HTMLElement>("[data-peek]")];
  let file = 0;
  function open(i: number) {
    file = i;
    tabs.forEach((tab, n) => tab.setAttribute("aria-selected", String(n === i)));
    peeks.forEach((peek, n) => peek.classList.toggle("on", n === i));
  }
  const tree = ref("tree");
  let turning = 0;
  const watch = new IntersectionObserver(
    ([entry]) => {
      clearInterval(turning);
      if (!entry.isIntersecting) return;
      tree.classList.add("seen");
      if (!still) turning = window.setInterval(() => open((file + 1) % tabs.length), FILE_MS);
    },
    { threshold: 0.25 },
  );
  watch.observe(tree);
  tabs.forEach((tab, i) =>
    tab.addEventListener("click", () => {
      watch.disconnect();
      clearInterval(turning);
      open(i);
    }),
  );
}
