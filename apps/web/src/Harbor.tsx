import { useEffect, useRef } from 'react';

export function Harbor({ detail = false }: { detail?: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ctx = canvas.current?.getContext('2d');
    if (!ctx) return;
    const paint = (color: string, x: number, y: number, w: number, h: number) => {
      ctx.fillStyle = color;
      ctx.fillRect(x, y, w, h);
    };
    const terrain = (x: number, y: number) => {
      const dx = (x - 177) / 133;
      const dy = (y - 85) / 58;
      return dx * dx + dy * dy + Math.sin(x * .06 + y * .05) * .085 + Math.cos(y * .19) * .06;
    };
    paint('#24586a', 0, 0, 360, 176);
    for (let y = 3; y < 176; y += 4) {
      for (let x = 0; x < 360; x += 4) {
        const hills = terrain(x, y);
        const seed = ((x * 17 + y * 73) ^ (x * y)) % 127;
        if (hills < .98) paint(seed < 12 ? '#8aa761' : seed < 35 ? '#779a55' : '#7e9d55', x, y, 4, 4);
        else if (hills < 1.20) paint(seed < 31 ? '#d3b47c' : '#e1c58b', x, y, 4, 4);
        else if (hills < 1.34) paint('#629f98', x, y, 4, 4);
        else if (hills < 1.62) paint('#377d82', x, y, 4, 4);
        else if (seed < 9) paint('#427c86', x, y, seed + 2, 1);
      }
    }
    paint('#a39e65', 102, 101, 152, 6);
    paint('#d5bc7d', 102, 98, 152, 6);
    paint('#d5bc7d', 174, 59, 9, 98);
    paint('#a39e65', 181, 60, 2, 94);
    const tree = (x: number, y: number) => {
      paint('#4e754b', x + 7, y + 15, 18, 6);
      paint('#704c38', x + 9, y + 12, 5, 9);
      paint('#315e49', x, y + 4, 23, 12);
      paint('#315e49', x + 4, y, 14, 19);
      paint('#507e4d', x + 3, y + 3, 13, 11);
      paint('#699454', x + 6, y + 2, 8, 5);
    };
    [[73,64],[86,53],[58,74],[260,60],[276,73],[256,81],[81,105],[275,108],[218,119],[122,53],[230,48]].forEach(([x,y]) => tree(x,y));
    const house = (x: number, y: number, roof: string, light: string, width: number) => {
      paint('#64824c', x + 5, y + 18, width + 8, 13);
      paint('#66402d', x, y + 11, width, 19);
      paint('#bc9063', x + 2, y + 11, width - 4, 16);
      paint('#f2ce8b', x + 4, y + 15, 7, 6);
      paint('#4a392b', x + width - 11, y + 16, 7, 14);
      paint(light, x + 8, y, width - 16, 3);
      paint(roof, x + 5, y + 3, width - 10, 4);
      paint(roof, x + 2, y + 7, width - 4, 4);
      paint('#563627', x - 3, y + 11, width + 6, 4);
    };
    house(162, 46, '#a9563e', '#df8c57', 32);
    paint('#324742', 176, 27, 3, 22);
    paint('#324742', 171, 33, 13, 2);
    paint('#eacc8f', 177, 26, 2, 6);
    if (!detail) {
      house(112, 73, '#3c7161', '#70a27d', 34);
      house(211, 72, '#b47c3d', '#e3ae5a', 35);
      paint('#eac385', 225, 88, 11, 7);
    }
    paint('#4e4540', 166, 139, 26, 33);
    paint('#ae794a', 169, 138, 20, 32);
    for (let y = 142; y < 171; y += 5) paint('#7a533c', 167, y, 24, 1);
    paint('#e4bd75', 164, 138, 4, 5);
    paint('#e4bd75', 190, 138, 4, 5);
    [[36,117],[314,65],[300,121],[51,37]].forEach(([x,y]) => {
      paint('#6ca5a2', x, y + 6, 16, 1);
      paint('#795839', x + 2, y + 2, 11, 3);
      paint('#e4bf82', x + 5, y, 5, 2);
    });
  }, [detail]);

  return <canvas className="harbor-art" ref={canvas} width="360" height="176" aria-hidden="true" />;
}
