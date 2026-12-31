// Each entry is x, y, width and height on a 16 by 16 pixel grid.
const cup = [[1, 4, 10, 1], [0, 5, 1, 9], [1, 14, 1, 1], [2, 15, 8, 1], [10, 14, 1, 1], [11, 5, 1, 1], [11, 12, 1, 2],
  [11, 6, 4, 1], [15, 7, 1, 4], [14, 11, 1, 1], [12, 12, 2, 1], [11, 8, 3, 1], [11, 9, 1, 1], [13, 9, 1, 1], [11, 10, 3, 1]];
const steam = [[4, 1, 1, 2], [8, 0, 1, 2], [7, 2, 1, 2]];
const path = (cells: number[][]) => cells.map(([x, y, w, h]) => `M${x} ${y}h${w}v${h}h${-w}z`).join('');

export function CoffeeCup() {
  return <svg className="coffee-cup" viewBox="0 0 16 16" width="48" height="48" fill="currentColor" shapeRendering="crispEdges" aria-hidden="true">
    <path className="coffee-steam" d={path(steam)}/><path d={path(cup)}/>
  </svg>;
}
