// 그래프 텍스처 — 캔버스 2D로 한 번 굽고 재사용 (기억 탭 고도화 설계서 4.3). 빛은 블러 필터 대신 미리 구운 텍스처 + 더하기 합성
import { Texture } from 'pixi.js';

const TAU = Math.PI * 2;
const cache = new Map();
function make(key, size, draw) {
  if (cache.has(key)) return cache.get(key);
  const c = document.createElement('canvas');
  c.width = c.height = size;
  draw(c.getContext('2d'), size);
  const t = Texture.from(c);
  cache.set(key, t);
  return t;
}

// 단단한 흰 원 (기존 점)
export const dotTexture = () => make('dot', 256, (g) => { g.fillStyle = '#fff'; g.beginPath(); g.arc(128, 128, 126, 0, TAU); g.fill(); });

// 부드러운 점: 반지름 70%까지 불투명, 가장자리로 0 — 1~2px로 줄어도 계단이 없다 (핵 점)
export const softDotTexture = () => make('dotSoft', 64, (g, s) => {
  const r = s / 2, gr = g.createRadialGradient(r, r, 0, r, r, r);
  gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.7, 'rgba(255,255,255,1)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, s, s);
});

// 빛: 가운데 0.9 → 30%에서 0.25 → 끝 0 (궤도 점 빛·성운·반짝임)
export const glowTexture = () => make('glow', 128, (g, s) => {
  const r = s / 2, gr = g.createRadialGradient(r, r, 0, r, r, r);
  gr.addColorStop(0, 'rgba(255,255,255,0.9)'); gr.addColorStop(0.3, 'rgba(255,255,255,0.25)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, s, s);
});

// 별밭 타일: 고정 씨앗 난수로 점 260개 (씨앗을 달리해 두 장)
export const starTexture = (seed = 1) => make(`star${seed}`, 512, (g, s) => {
  let x = seed * 9301 + 49297;
  const rnd = () => { x = (x * 1103515245 + 12345) % 2147483648; return x / 2147483648; };
  for (let i = 0; i < 260; i++) {
    g.fillStyle = `rgba(255,255,255,${(0.25 + rnd() * 0.75).toFixed(2)})`;
    g.beginPath(); g.arc(rnd() * s, rnd() * s, 0.4 + rnd() * 0.7, 0, TAU); g.fill();
  }
});
