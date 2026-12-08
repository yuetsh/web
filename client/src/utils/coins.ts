// 游戏板块用金币换的名字图标：用的是游戏内置素材的图集（public/game/sheets，见 assets.json）。
// key 和后端 services/coins.ts 的商店一致
interface Sheet {
  file: string
  size: number
  cols: number
}
const SHEETS: Record<string, Sheet> = {
  platformer: { file: "platformer.png", size: 18, cols: 20 },
  characters: { file: "platformer-characters.png", size: 24, cols: 9 },
  food: { file: "platformer-food.png", size: 18, cols: 16 },
  ships: { file: "shmup-ships.png", size: 32, cols: 4 },
  dungeon: { file: "dungeon.png", size: 16, cols: 12 },
}
const ICONS: Record<string, [keyof typeof SHEETS, number]> = {
  coin: ["platformer", 151],
  gem: ["platformer", 67],
  heart: ["platformer", 44],
  key: ["platformer", 27],
  mushroom: ["platformer", 128],
  sword: ["dungeon", 104],
  "potion-red": ["dungeon", 115],
  chest: ["dungeon", 89],
  donut: ["food", 13],
  "ice-cream": ["food", 107],
  knight: ["dungeon", 96],
  wizard: ["dungeon", 84],
  "monster-ghost": ["dungeon", 121],
  "enemy-slime": ["characters", 18],
  "ship-blue": ["ships", 0],
  snowman: ["platformer", 145],
}

// 画成 px 大小的一格的 CSS
export function iconStyle(key: string | null | undefined, px = 16): Record<string, string> | null {
  const icon = key ? ICONS[key] : undefined
  if (!icon) return null
  const sheet = SHEETS[icon[0]]!
  const scale = px / sheet.size
  const col = icon[1] % sheet.cols
  const row = Math.floor(icon[1] / sheet.cols)
  return {
    width: `${px}px`,
    height: `${px}px`,
    backgroundImage: `url(/game/sheets/${sheet.file})`,
    backgroundSize: `${sheet.cols * sheet.size * scale}px auto`,
    backgroundPosition: `-${col * px}px -${row * px}px`,
    imageRendering: "pixelated",
  }
}
