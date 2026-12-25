import "./style.css";
import { FirewoodGame, type Progress } from "./game.ts";

function find<T extends HTMLElement>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) {
    throw new Error(`missing ${selector}`);
  }
  return element;
}

const canvas = find<HTMLCanvasElement>("#board");
const loader = find("#loader");
const progress = find("#progress");
const hint = find("#hint");
const hud = find("#hud");
const sound = find<HTMLButtonElement>("#sound");

const TIMES = ["清晨", "正午", "黄昏", "入夜"];

function showProgress({ splits, goal, bundles }: Progress): void {
  find("#time").textContent = TIMES[bundles % TIMES.length];
  find("#splits").textContent = `${splits} / ${goal}`;
  find("#bundles").textContent = `已捆 ${bundles} 捆`;
  find("#fill").style.transform = `scaleX(${splits / goal})`;
  if (splits === 0) {
    hud.classList.remove("is-done");
    void hud.offsetWidth;
    hud.classList.add("is-done");
  }
}

try {
  const game = await FirewoodGame.create(canvas, {
    onLoad: (ratio) => {
      progress.style.transform = `scaleX(${ratio})`;
    },
    onFirstChop: () => hint.classList.add("is-hidden"),
    onProgress: showProgress,
  });
  document.body.classList.add("is-ready");
  if (import.meta.env.DEV) {
    Object.assign(window, { firewood: game });
  }
  sound.addEventListener("click", () => {
    const muted = sound.getAttribute("aria-pressed") === "true";
    game.setMuted(muted);
    sound.setAttribute("aria-pressed", String(!muted));
    sound.setAttribute("aria-label", muted ? "打开声音" : "关闭声音");
  });
} catch (error) {
  console.error(error);
  loader.textContent = "没能走进桃林。请检查网络后刷新，或换一个支持 WebGL 的浏览器。";
  loader.classList.add("is-error");
}
