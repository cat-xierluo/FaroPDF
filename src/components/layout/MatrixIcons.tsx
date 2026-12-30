// 9 × 9 手绘点阵。每个字形只生成一个路径，避免列表中每个点都挂一个节点。
interface IconProps {
  size?: number;
  filled?: boolean;
}

function dots(rows: string[]) {
  return rows.map((row, y) => Array.from(row, (cell, x) =>
    cell === "#" ? `M${x - 0.46} ${y}a.46 .46 0 1 0 .92 0a.46 .46 0 1 0 -.92 0` : "",
  ).join("")).join("");
}

export function glyph(rows: string[], solid?: string[]) {
  const outline = dots(rows);
  const filledPath = solid && dots(solid);
  return function DottedIcon({ size = 16, filled }: IconProps) {
    return (
      <svg className="matrix-icon" aria-hidden="true" focusable="false" width={size} height={size}
        viewBox="-.75 -.75 9.5 9.5" fill="currentColor">
        <path d={filled && filledPath ? filledPath : outline} />
      </svg>
    );
  };
}

function mirror(rows: string[]) {
  return rows.map((row) => Array.from(row).reverse().join(""));
}

const back = [
  "....#....",
  "...#.....",
  "..#......",
  ".#.......",
  "#########",
  ".#.......",
  "..#......",
  "...#.....",
  "....#....",
];
export const ArrowLeft = glyph(back);
export const ArrowRight = glyph(mirror(back));

const previous = [
  "......#..",
  ".....#...",
  "....#....",
  "...#.....",
  "..#......",
  "...#.....",
  "....#....",
  ".....#...",
  "......#..",
];
export const ChevronLeft = glyph(previous);
export const ChevronRight = glyph(mirror(previous));

export const ChevronDown = glyph(previous.map((_, x) => previous.map((row) => row[8 - x]).join("")));

export const Minus = glyph([
  ".........",
  ".........",
  ".........",
  ".........",
  "#########",
  ".........",
  ".........",
  ".........",
  ".........",
]);

export const Plus = glyph([
  "....#....",
  "....#....",
  "....#....",
  "....#....",
  "#########",
  "....#....",
  "....#....",
  "....#....",
  "....#....",
]);

export const Maximize = glyph([
  "###...###",
  "#.......#",
  "#.......#",
  ".........",
  ".........",
  ".........",
  "#.......#",
  "#.......#",
  "###...###",
]);

const turn = [
  "...####..",
  "#.#....#.",
  "##......#",
  "####....#",
  "........#",
  "........#",
  "........#",
  "..#....#.",
  "...####..",
];
export const RotateCcw = glyph(turn);
export const RotateCw = glyph(mirror(turn));

export const X = glyph([
  ".........",
  ".#.....#.",
  "..#...#..",
  "...#.#...",
  "....#....",
  "...#.#...",
  "..#...#..",
  ".#.....#.",
  ".........",
]);

export const FileText = glyph([
  ".#####...",
  ".#...##..",
  ".#...###.",
  ".#.....#.",
  ".#.###.#.",
  ".#.....#.",
  ".#.##..#.",
  ".#.....#.",
  ".#######.",
]);

export const FolderOpen = glyph([
  ".........",
  "####.....",
  "#...####.",
  "#........",
  "#.#######",
  "#.#.....#",
  "##.....#.",
  "########.",
  ".........",
]);

export const PanelLeft = glyph([
  ".........",
  "#########",
  "#..#....#",
  "#..#....#",
  "#..#....#",
  "#..#....#",
  "#..#....#",
  "#########",
  ".........",
]);

export const Bookmark = glyph([
  ".#######.",
  ".#.....#.",
  ".#.....#.",
  ".#.....#.",
  ".#.....#.",
  ".#.....#.",
  ".#..#..#.",
  ".#.#.#.#.",
  ".##...##.",
], [
  ...Array<string>(7).fill(".#######."),
  ".###.###.",
  ".##...##.",
]);

export const Search = glyph([
  "..###....",
  ".#...#...",
  "#.....#..",
  "#.....#..",
  "#.....#..",
  ".#...#...",
  "..###.#..",
  ".......#.",
  "........#",
]);

export const Settings = glyph([
  "...###...",
  ".#.#.#.#.",
  ".##...##.",
  "##..#..##",
  "#..#.#..#",
  "##..#..##",
  ".##...##.",
  ".#.#.#.#.",
  "...###...",
]);

export const GalleryVertical = glyph([
  ".#######.",
  ".........",
  "#########",
  "#.......#",
  "#.......#",
  "#.......#",
  "#########",
  ".........",
  ".#######.",
]);

export const ListTree = glyph([
  "#........",
  "#........",
  "###.#####",
  "#........",
  "#........",
  "#........",
  "###.####.",
  ".........",
  ".........",
]);

export const Lock = glyph([
  "...###...",
  "..#...#..",
  "..#...#..",
  ".#######.",
  ".#.....#.",
  ".#..#..#.",
  ".#..#..#.",
  ".#.....#.",
  ".#######.",
]);

export const AlertTriangle = glyph([
  "....#....",
  "...#.#...",
  "...#.#...",
  "..#.#.#..",
  "..#.#.#..",
  ".#.....#.",
  ".#..#..#.",
  "#.......#",
  "#########",
]);

export const Keyboard = glyph([
  ".........",
  "#########",
  "#.......#",
  "##.#.#.##",
  "#.......#",
  "##.###.##",
  "#.......#",
  "#########",
  ".........",
]);

export const Info = glyph([
  "..#####..",
  ".#.....#.",
  "#...#...#",
  "#.......#",
  "#..##...#",
  "#...#...#",
  "#..###..#",
  ".#.....#.",
  "..#####..",
]);

export const Book = glyph([
  ".........",
  "###...###",
  "#..#.#..#",
  "#...#...#",
  "#...#...#",
  "#...#...#",
  "#...#...#",
  "###.#.###",
  "...###...",
]);
