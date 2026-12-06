type Rect = (color: string, x: number, y: number, width: number, height: number) => void;
export type LandmarkKind = 'dock' | 'board' | 'radio' | 'directory' | 'gate' | 'brief' | 'bench' |
  'leaderboard' | 'prize' | 'submission';

const ink = '#243e44';
const wood = '#7d553c';
const timber = '#ab7a4e';
const paleWood = '#d4a26e';
const paper = '#f2dca5';
const stone = '#bdc9b5';
const stoneShade = '#879c91';
const mint = '#75bfa8';
const blue = '#517e88';
const brass = '#edbf68';

export function paintLandmark(rect: Rect, kind: LandmarkKind, width: number, height: number) {
  const center = width / 2;
  const edge = height - 4;
  const outline = (x: number, y: number, w: number, h: number, fill: string) => {
    rect(ink, x, y, w, h);
    rect(fill, x + 2, y + 2, w - 4, h - 4);
  };
  const pin = (x: number, y: number) => {
    rect(paper, x, y, 9, 11);
    rect(wood, x + 3, y + 2, 3, 1);
    rect(timber, x + 2, y + 6, 5, 1);
  };
  const post = (x: number, y: number, h: number) => {
    outline(x, y, 6, h, timber);
  };

  switch (kind) {
    case 'dock':
      post(0, 4, height - 5);
      post(width - 6, 4, height - 5);
      rect(paleWood, 6, 7, 16, 3);
      rect(paleWood, width - 22, 7, 16, 3);
      outline(6, 14, 10, 10, brass);
      outline(width - 16, 14, 10, 10, brass);
      break;
    case 'board':
      post(8, 19, edge - 19);
      post(width - 14, 19, edge - 19);
      outline(5, 18, width - 10, 31, wood);
      for (const x of [13, 26, 42, 57]) pin(x, x % 2 ? 27 : 30);
      outline(0, 10, width, 12, '#b47b4d');
      for (let x = 4; x + 6 <= width; x += 12) rect(brass, x, 13, 6, 6);
      rect(paleWood, 7, 50, width - 14, 3);
      break;
    case 'radio':
      outline(8, 28, width - 16, height - 32, stone);
      outline(5, 23, width - 10, 13, blue);
      rect('#9bc6be', 9, 26, width - 18, 2);
      outline(center - 5, 5, 10, 21, blue);
      rect(ink, center - 13, 10, 26, 3);
      rect(ink, center - 9, 16, 18, 3);
      rect(brass, center - 1, 2, 3, 5);
      outline(center - 5, 42, 10, 16, blue);
      outline(15, 42, 12, 11, '#c5e2d1');
      outline(width - 27, 42, 12, 11, '#c5e2d1');
      break;
    case 'directory':
      outline(7, 16, width - 14, height - 20, '#d8c8a6');
      outline(7, 5, 24, 19, '#b16853');
      rect(brass, 13, 9, 12, 3);
      outline(31, 20, width - 34, 15, '#416f77');
      for (let x = 35; x < width - 7; x += 10) rect(paper, x, 23, 5, 9);
      outline(38, 39, 31, 13, paleWood);
      outline(15, 35, 11, 23, blue);
      break;
    case 'gate':
      outline(3, 19, 10, edge - 19, stoneShade);
      outline(width - 13, 19, 10, edge - 19, stoneShade);
      outline(3, 15, width - 6, 9, stone);
      outline(8, 8, width - 16, 10, stone);
      outline(15, 3, width - 30, 11, stone);
      rect(mint, center - 2, 5, 4, 4);
      rect(brass, 6, 27, 3, 3);
      rect(brass, width - 9, 27, 3, 3);
      break;
    case 'brief':
      post(center - 4, 28, edge - 28);
      outline(8, 13, width - 16, 30, stone);
      outline(19, 8, width - 38, 8, stoneShade);
      rect(paper, 14, 21, width - 28, 14);
      rect(wood, 19, 25, width - 38, 2);
      rect(wood, 19, 30, width - 46, 2);
      outline(center - 11, edge - 6, 22, 6, stoneShade);
      break;
    case 'bench':
      post(6, 19, 12);
      post(width - 12, 19, 12);
      outline(3, 15, width - 6, 10, timber);
      outline(9, 5, 15, 12, blue);
      rect(mint, 13, 8, 7, 5);
      rect(paper, width - 18, 11, 9, 6);
      break;
    case 'leaderboard':
      post(7, 30, edge - 30);
      post(width - 13, 30, edge - 30);
      outline(4, 10, width - 8, 40, blue);
      outline(18, 4, width - 36, 11, '#315766');
      for (let row = 0; row < 3; row++) {
        const y = 20 + row * 8;
        rect(row === 0 ? brass : mint, 12, y, 5, 4);
        rect(stone, 22, y + 1, 43 - row * 8, 2);
      }
      break;
    case 'prize':
      outline(5, 43, width - 10, 17, stoneShade);
      outline(12, 35, width - 24, 13, stone);
      outline(center - 15, 9, 30, 15, brass);
      outline(center - 10, 21, 20, 9, brass);
      rect(ink, center - 4, 28, 8, 9);
      rect(brass, center - 2, 29, 4, 7);
      outline(center - 25, 11, 12, 9, brass);
      outline(center + 13, 11, 12, 9, brass);
      rect(mint, center - 4, 48, 8, 5);
      break;
    case 'submission':
      outline(6, 20, width - 12, height - 24, timber);
      outline(3, 12, width - 6, 11, '#a45d4f');
      outline(13, 6, width - 26, 8, '#b97459');
      outline(10, 29, width - 20, 14, '#4b6870');
      rect(paper, 15, 32, width - 30, 4);
      outline(center - 8, 47, 16, 10, paleWood);
      rect(wood, center - 1, 49, 3, 6);
      break;
  }
}
