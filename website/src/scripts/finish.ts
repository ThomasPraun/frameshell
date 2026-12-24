/*
 * Demos of the Finish section. The markup is each demo's finished state, so the page reads the
 * same without scripts or with reduced motion. Otherwise a demo loops only while it is on screen.
 */
const still = matchMedia("(prefers-reduced-motion: reduce)");
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** One pass of a demo; it should return early once `live()` is false. */
type Pass = (live: () => boolean) => Promise<void>;

function demo(name: string, setup: (cell: HTMLElement) => Pass): void {
  const cell = document.querySelector<HTMLElement>(`[data-demo="${name}"]`);
  if (!cell) return;
  const pass = setup(cell);
  let visible = false;
  let running = false;
  const live = () => visible && !document.hidden && !still.matches;
  const run = async () => {
    if (running) return;
    running = true;
    cell.classList.add("live");
    while (live()) await pass(live);
    cell.classList.remove("live");
    running = false;
  };
  const wake = () => live() && void run();
  new IntersectionObserver(
    ([entry]) => {
      visible = entry.isIntersecting;
      wake();
    },
    { threshold: 0.35 },
  ).observe(cell.querySelector(".stage")!);
  document.addEventListener("visibilitychange", wake);
  still.addEventListener("change", wake);
}

const all = (root: ParentNode, sel: string) => [...root.querySelectorAll<HTMLElement>(sel)];
const mark = (els: HTMLElement[], on: (i: number) => boolean, cls: string) =>
  els.forEach((el, i) => el.classList.toggle(cls, on(i)));

demo("colour", (cell) => {
  const base = cell.querySelector<HTMLImageElement>("[data-base]")!;
  const over = cell.querySelector<HTMLElement>("[data-over]")!;
  const next = over.querySelector("img")!;
  const edge = cell.querySelector<HTMLElement>("[data-edge]")!;
  const buttons = all(cell, "[data-look]");
  let at = 0;
  let chosen = false;
  let turn = 0;

  const show = async (i: number) => {
    const mine = ++turn;
    at = i;
    buttons.forEach((b, j) => b.setAttribute("aria-pressed", String(j === i)));
    const look = buttons[i].dataset.look;
    const src = look ? `/media/look-${look}.jpg` : "/media/podcast-poster.jpg";
    next.src = src;
    await next.decode().catch(() => {});
    if (mine !== turn) return;
    if (!still.matches) {
      const timing = { duration: 1100, easing: "cubic-bezier(0.6, 0, 0.2, 1)" };
      edge.animate([{ left: "0", opacity: 1 }, { left: "100%", opacity: 1 }], timing);
      await over
        .animate([{ clipPath: "inset(0 100% 0 0)" }, { clipPath: "inset(0 0% 0 0)" }], { ...timing, fill: "forwards" })
        .finished.catch(() => {});
      if (mine !== turn) return;
    }
    base.src = src;
    await base.decode().catch(() => {});
    if (mine === turn) over.getAnimations().forEach((a) => a.cancel());
  };

  buttons.forEach((b, i) =>
    b.addEventListener("click", () => {
      chosen = true;
      over.getAnimations().forEach((a) => a.cancel());
      edge.getAnimations().forEach((a) => a.cancel());
      void show(i);
    }),
  );
  return async (live) => {
    await wait(1500);
    if (!chosen && live()) await show((at + 1) % buttons.length);
  };
});

demo("shoot", (cell) => {
  const words = all(cell, ".prompter p span");
  const name = cell.querySelector<HTMLElement>("[data-take-name]")!;
  const verdict = cell.querySelector<HTMLElement>("[data-verdict]")!;
  const skipped = Number(cell.dataset.skipped);
  const take = async (n: number, skip: number, live: () => boolean) => {
    name.textContent = cell.dataset.take!.replace("{n}", String(n));
    verdict.classList.remove("show");
    words.forEach((w) => (w.className = ""));
    await wait(600);
    for (let i = 0; i < words.length && live(); i++) {
      if (i === skip) continue;
      words[i].className = "said now";
      await wait(170 + words[i].textContent!.length * 26);
      words[i].className = "said";
    }
    const word = words[skip]?.textContent?.replace(/[.,]/g, "");
    if (word) words[skip].className = "skip";
    verdict.textContent = word ? cell.dataset.missed!.replace("{word}", word) : cell.dataset.match!;
    verdict.classList.toggle("bad", Boolean(word));
    verdict.classList.add("show");
    await wait(2200);
  };
  return async (live) => {
    await take(1, skipped, live);
    if (live()) await take(2, -1, live);
  };
});

demo("variants", (cell) => {
  const frame = cell.querySelector<HTMLElement>(".frame")!;
  const tabs = all(cell, ".tabs li");
  return async (live) => {
    for (let i = 0; i < tabs.length && live(); i++) {
      frame.dataset.size = String(i);
      mark(tabs, (j) => j === i, "on");
      await wait(1900);
    }
  };
});

demo("music", (cell) => {
  const song = cell.querySelector<HTMLElement>("[data-song]")!;
  const tabs = all(cell, ".tabs li");
  const steps = ["beat", "duck", "land"];
  return async (live) => {
    song.classList.remove(...steps);
    mark(tabs, () => false, "on");
    await wait(1600);
    for (let i = 0; i < steps.length && live(); i++) {
      song.classList.add(steps[i]);
      mark(tabs, (j) => j <= i, "on");
      await wait(i === steps.length - 1 ? 3600 : 1800);
    }
  };
});

demo("titles", (cell) => {
  const cards = cell.querySelector<HTMLElement>("[data-cards]")!;
  const times = [700, 2600, 1100, 2800];
  return async (live) => {
    for (let i = 0; i < times.length && live(); i++) {
      cards.dataset.step = String(i);
      await wait(times[i]);
    }
  };
});

demo("brand", (cell) => {
  const url = cell.querySelector<HTMLElement>("[data-url]")!;
  const full = url.textContent!;
  const found = all(cell, ".found");
  return async (live) => {
    mark(found, () => false, "in");
    for (let i = 0; i <= full.length; i++) {
      url.textContent = full.slice(0, i) || "\u200b";
      if (live()) await wait(60);
    }
    for (let i = 0; i < found.length; i++) {
      if (live()) await wait(650);
      found[i].classList.add("in");
    }
    await wait(3400);
  };
});

demo("voice", (cell) => {
  const words = all(cell, ".say span");
  const bars = all(cell, ".sound i");
  const caption = cell.querySelector<HTMLElement>(".cap")!;
  return async (live) => {
    caption.classList.remove("in");
    mark(bars, () => false, "in");
    words.forEach((w) => (w.className = ""));
    await wait(700);
    for (let i = 0; i < bars.length && live(); i++) {
      const at = Math.floor((i / bars.length) * words.length);
      words.forEach((w, j) => (w.className = j < at ? "said" : j === at ? "said now" : ""));
      bars[i].classList.add("in");
      await wait(62);
    }
    words.forEach((w) => (w.className = "said"));
    mark(bars, () => true, "in");
    await wait(300);
    caption.classList.add("in");
    await wait(2800);
  };
});

demo("reference", (cell) => {
  const strip = cell.querySelector<HTMLElement>("[data-rhythm]")!;
  return async () => {
    strip.classList.remove("match");
    await wait(1200);
    strip.classList.add("scanning");
    await wait(1600);
    strip.classList.remove("scanning");
    strip.classList.add("match");
    await wait(3400);
  };
});

demo("handoff", (cell) => {
  const rows = all(cell, ".outputs li");
  return async (live) => {
    mark(rows, () => false, "in");
    await wait(800);
    for (const row of rows) {
      row.classList.add("in");
      if (live()) await wait(480);
    }
    await wait(3000);
  };
});
