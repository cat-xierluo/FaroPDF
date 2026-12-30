// 自绘灯塔和书页。大图按 32 格排版，小尺寸另画 16 格图，保留灯室和书脊。
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

function emblem(size) {
  const small = size < 32;
  const grid = small ? 16 : 32;
  const unit = 1024 / grid;
  const parts = [];
  const white = "#fff";
  const ice = "#add7ff";
  const lamp = "#ffe66c";
  const tile = (x, y, color, width = 1, height = 1, alpha = 1, gap = small ? 0 : .10) => {
    parts.push(`<rect x="${x+gap/2}" y="${y+gap/2}" width="${width-gap}" height="${height-gap}" rx="${gap}" fill="${color}" opacity="${alpha}"/>`);
  };
  function row(y, from, to, color) {
    for (let x = from; x < to; x++) tile(x, y, color);
  }
  if (small) {
    tile(7, 2, white, 2);
    tile(6, 3, white, 4);
    tile(7, 4, lamp, 2, 2);
    for (const x of [2, 4, 10, 12]) tile(x, 4, ice, 2, 2, x===2||x===12 ? .45 : .85, .22);
    tile(5, 6, white, 6);
    tile(7, 7, white, 2, 2);
    tile(6, 9, white, 4, 1);
    for (const x of [2, 10]) tile(x, 11, white, 4, 2);
    tile(6,12,white,4,2);
  } else {
    // 两束光在外侧逐点淡出，正中央保留暖黄灯芯。
    for (let j = 0; j < 9; j++) {
      const h = j < 3 ? 2 : j < 7 ? 4 : 6;
      for (const x of [12-j,19+j]) for (let y = 10-h/2; y < 10+h/2; y++)
        tile(x, y, "#e7f6ff", 1, 1, .96 - j*.08, .12+j*.026);
    }
    row(4,15,17,white);
    row(5,14,18,white);
    row(6,12,20,white);
    row(7,11,21,white);
    tile(14,8.55,lamp,4,2.9,1,.13);
    row(12,11,21,white);
    row(13,12,20,ice);
    for (let y=14;y<=20;y++) {
      const w = y<16 ? 2 : y<19 ? 3 : 4;
      for (let x=16-w;x<16+w;x++) {
        if ((y===16 || y===19) && x===15) continue;
        tile(x,y,x>=17 ? ice : white);
      }
    }
    for (let i=0;i<12;i++) {
      const top = i < 4 ? 21 : i < 8 ? 22 : i < 11 ? 23 : 24;
      for (const x of [4+i,27-i]) {
        tile(x,top,white);
        tile(x,top+1,white);
        tile(x,top+2.86,ice,1,.95,.97,.1);
      }
    }
  }
  const pad = size <= 64 ? 0 : 74;
  const side = 1024-2*pad;
  const rad = side*.229;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 1024 1024">
    <defs>
      <linearGradient id="face" x1=".24" y1="0" x2=".68" y2="1">
        <stop stop-color="#3880ff"/><stop offset=".47" stop-color="#184eff"/><stop offset="1" stop-color="#092da8"/>
      </linearGradient>
      <linearGradient id="rim" x2="0" y2="1"><stop stop-color="#8cbfff"/><stop offset="1" stop-color="#173bc1"/></linearGradient>
    </defs>
    <rect x="${pad}" y="${pad}" width="${side}" height="${side}" rx="${rad}" fill="url(#rim)"/>
    <rect x="${pad+5}" y="${pad+6}" width="${side-10}" height="${side-10}" rx="${rad-4}" fill="url(#face)"/>
    <g transform="translate(${pad} ${pad}) scale(${unit*side/1024})">${parts.join("")}</g>
  </svg>`;
}

const render = size => execFileSync("rsvg-convert", ["--format", "png"], {
  input: emblem(size), maxBuffer: 8*1024*1024,
});

function icns() {
  const layers = Object.entries({ icp4:16, icp5:32, icp6:64, ic07:128, ic08:256,
    ic09:512, ic10:1024, ic11:32, ic12:64, ic13:256, ic14:512 });
  const chunk = (tag, data) => {
    const header = Buffer.alloc(8);
    header.write(tag);
    header.writeUInt32BE(8 + data.length, 4);
    return Buffer.concat([header, data]);
  };
  return chunk("icns", Buffer.concat(layers.map(([tag, size]) => chunk(tag, render(size)))));
}

function ico() {
  const sizes = [16, 24, 32, 48, 64, 128, 256];
  const header = Buffer.alloc(6 + 16*sizes.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(sizes.length, 4);
  let offset = header.length;
  const layers = sizes.map((size, i) => {
    const data = render(size);
    const pos = 6 + 16*i;
    header[pos] = header[pos+1] = size%256;
    header.writeUInt16LE(1, pos+4);
    header.writeUInt16LE(32, pos+6);
    header.writeUInt32LE(data.length, pos+8);
    header.writeUInt32LE(offset, pos+12);
    offset += data.length;
    return data;
  });
  return Buffer.concat([header, ...layers]);
}

export function buildMatrixIcons(root) {
  const write = (path, content) => writeFileSync(join(root, path), content);
  const folder = "src-tauri/icons/";
  for (const dir of [folder, "docs", "public"]) mkdirSync(join(root, dir), { recursive: true });
  const icons = { "icon-source": 1024, icon: 512, "32x32": 32, "128x128":128, "128x128@2x":256, StoreLogo:50 };
  for (const n of [30,44,71,89,107,142,150,284,310]) icons["Square"+n+"x"+n+"Logo"] = n;
  for (const [name, n] of Object.entries(icons)) write(folder + name + ".png", render(n));
  write("public/favicon.png", render(32));
  write("docs/icon-128.png", render(128));
  write(folder+"icon.icns", icns());
  write(folder+"icon.ico", ico());
}
