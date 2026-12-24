/**
 * How the material library is organised: groups of categories, and a line icon for every material.
 * An icon comes from the material's name (first matching rule), else its sub-group, else its category.
 */
export const MATERIAL_ICONS = {
  equipment: 'M6 2h12v20H6zM9 6h6M9 10h6M9 14h6M9 18h.01M12 18h.01',
  desk: 'M3 9h18M5 9v10M19 9v10M13 9v5h6',
  workstation: 'M3 14h18M5 14v6M19 14v6M8 4h8v6H8zM12 10v4',
  chair: 'M8 3h8v9H8zM6 12h12v3H6zM12 15v4M8 21l4-2 4 2',
  stool: 'M6 6h12v3H6zM8 9l-2 12M16 9l2 12M7 16h10',
  bench: 'M3 11h18v3H3zM5 14v6M19 14v6M4 6h16v5',
  table: 'M12 7c5 0 9 1 9 2.5S17 12 12 12s-9-1-9-2.5S7 7 12 7zM12 12v8M8 20h8',
  board: 'M3 4h18v12H3zM8 20l2-4M16 20l-2-4M7 8h6M7 11h9',
  sofa: 'M5 11V7a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v4M3 11h3v4h12v-4h3v8H3zM6 19v2M18 19v2',
  booth: 'M5 2h14v20H5zM8 5h8v14H8zM14 12h.01',
  divider: 'M3 4h5v15H3zM9.5 4h5v15h-5zM16 4h5v15h-5zM5 19v2M19 19v2',
  fridge: 'M6 2h12v20H6zM6 9h12M9 5v2M9 12v4',
  coffee: 'M4 9h13v6a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5zM17 10h2a2 2 0 0 1 0 5h-2M8 3v3M12 3v3',
  cooking: 'M4 4h16v17H4zM4 9h16M7 6.5h.01M10 6.5h.01M7 12h10v6H7z',
  sink: 'M3 12h18v3a5 5 0 0 1-5 5H8a5 5 0 0 1-5-5zM12 12V6a3 3 0 0 1 6 0v1',
  food: 'M7 3v7a2 2 0 0 0 4 0V3M9 12v9M16 3c-2 2-2 6 0 9v9',
  bin: 'M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7M14 10v7',
  cabinet: 'M4 3h16v17H4zM12 3v17M9.5 11v2M14.5 11v2M6 20v2M18 20v2',
  shelf: 'M4 2v20M20 2v20M4 7h16M4 13h16M4 19h16M7 3v4M10 3v4M14 9v4M17 9v4',
  drawers: 'M4 3h16v18H4zM4 9h16M4 15h16M10 6h4M10 12h4M10 18h4',
  locker: 'M4 2h16v20H4zM9.3 2v20M14.6 2v20M6 5h1.5M11 5h2M16.5 5H18M7.5 12v2M13 12v2M18 12v2',
  coat: 'M12 7a2 2 0 1 1 2-2c0 2-2 1.500-2 4l9 7v2H3v-2z',
  screen: 'M2 4h20v13H2zM8 21h8M12 17v4',
  laptop: 'M5 5h14v10H5zM2 19h20l-2-4H4z',
  keyboard: 'M2 7h20v10H2zM6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10',
  camera: 'M3 7h4l2-3h6l2 3h4v13H3zM12 10a3.500 3.500 0 1 0 0 7 3.500 3.500 0 0 0 0-7z',
  sound: 'M6 2h12v20H6zM12 6h.01M12 11a4 4 0 1 0 0 8 4 4 0 0 0 0-8z',
  phone: 'M7 2h10v20H7zM11 18h2',
  printer: 'M7 8V3h10v5M4 8h16v9h-3M7 17H4M7 13h10v8H7z',
  server: 'M4 3h16v5H4zM4 10h16v5H4zM4 17h16v4H4zM7 5.500h.01M7 12.500h.01M7 19h.01',
  wifi: 'M2 9a15 15 0 0 1 20 0M5.500 13a10 10 0 0 1 13 0M9 16.500a5 5 0 0 1 6 0M12 20h.01',
  power: 'M13 2L5 13h6l-1 9 8-12h-6z',
  book: 'M4 4h6a2 2 0 0 1 2 2v14a2 2 0 0 0-2-2H4zM20 4h-6a2 2 0 0 0-2 2v14a2 2 0 0 1 2-2h6z',
  pen: 'M4 20l1-5L16 4l4 4L9 19zM14 6l4 4',
  bag: 'M5 8h14v13H5zM9 8V6a3 3 0 0 1 6 0v2M9 13h6',
  plant: 'M8 15h8l-1 7H9zM12 15V8M12 10c-5 0-6-3-6-6 4 0 6 2 6 6zM12 8c0-4 2-5 6-5 0 4-2 6-6 6',
  tree: 'M12 13v9M12 2a5 5 0 0 1 4 8 4 4 0 0 1-2 5h-4a4 4 0 0 1-2-5 5 5 0 0 1 4-8zM8 22h8',
  flower: 'M12 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM8 8a2 2 0 1 0 2-3M16 8a2 2 0 1 1-2-3M12 8v6M8 14h8l-1.500 8h-5z',
  lamp: 'M8 3h8l3 8H5zM12 11v9M8 21h8',
  ceilinglight: 'M12 2v5M5 13a7 6 0 0 1 14 0zM10 16a2 2 0 0 0 4 0',
  rug: 'M4 6h16v12H4zM7 9h10v6H7zM4 6l-2-1M4 10H2M4 14H2M4 18l-2 1M20 6l2-1M20 10h2M20 14h2M20 18l2 1',
  art: 'M3 4h18v16H3zM6 17l4-5 3 3 2-2 3 4M15.500 8.500h.01',
  mirror: 'M12 2c4 0 6 4 6 9s-2 9-6 9-6-4-6-9 2-9 6-9zM9 10l3-3M10 14l4-4M9 22h6',
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2',
  curtain: 'M3 3h18M5 3v17c3-3 4-9 4-17M19 3v17c-3-3-4-9-4-17',
  pet: 'M12 12c-3 0-5 3-5 5s2 3 5 3 5-1 5-3-2-5-5-5zM5 10h.01M9 6h.01M15 6h.01M19 10h.01',
  sign: 'M5 3h14v9H5zM12 12v9M8 21h8M8 7.500h8',
  gate: 'M4 5v16M20 5v16M4 9h16M4 14h16M9 9v5M15 9v5',
  stage: 'M2 14h20v6H2zM6 14V9h12v5M10 9V5h4v4',
  fitness: 'M4 8v8M7 6v12M17 6v12M20 8v8M7 12h10',
  bed: 'M3 6v14M3 16h18v4M3 11h13a5 5 0 0 1 5 5M7 11V8h4v3',
  game: 'M7 8h10a5 5 0 0 1 4 8c-1 2-3 2-4 0l-1-1H8l-1 1c-1 2-3 2-4 0a5 5 0 0 1 4-8zM8 10.500v3M6.500 12h3M16 12h.01',
  ball: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c4 5 4 13 0 18M12 3c-4 5-4 13 0 18',
  music: 'M9 18V5l11-2v13M9 18a3 3 0 1 1-3-3 3 3 0 0 1 3 3zM20 16a3 3 0 1 1-3-3 3 3 0 0 1 3 3z',
  lab: 'M9 2h6M10 2v7L4 20a1 1 0 0 0 1 2h14a1 1 0 0 0 1-2L14 9V2M7 15h10',
  tool: 'M14 6a4 4 0 0 1 6-2l-3 3 1 2 3-1a4 4 0 0 1-6 3l-8 10-3-3 9-8a4 4 0 0 1 1-4z',
  robot: 'M5 8h14v11H5zM12 8V4M12 3h.01M9 12h.01M15 12h.01M9 16h6M2 12v3M22 12v3',
  machine: 'M3 9h11v12H3zM14 13h7v8h-7zM6 9V4h5v5M6 14h5M6 17h5',
  column: 'M8 5h8v14H8zM6 2h12v3H6zM6 19h12v3H6z',
  stairs: 'M3 21h18V3h-4v5h-5v5H7v4H3z',
  door: 'M5 21V3h11v18M3 21h18M13 12h.01',
  wall: 'M3 4h18v16H3zM3 9.500h18M3 15h18M9 4v5.500M15 9.500V15M9 15v5',
  toilet: 'M6 2h5v9H6zM6 11h13a6 6 0 0 1-6 6v5H7v-5a5 5 0 0 1-1-3z',
  shower: 'M4 22V6a4 4 0 0 1 8 0M8 10a4 4 0 0 1 8 0zM9 14v2M12 14v5M15 14v2',
  climate: 'M2 5h20v8H2zM5 10h14M7 17c0 2-2 2-2 4M12 17v4M17 17c0 2 2 2 2 4',
  fan: 'M12 10a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM12 10c-3-7 3-9 4-6s-1 4-2.500 6.500M14 13c7 1 5 7 2 6s-3-3-5-5M10 13c-5 5-8 0-6-2s4-1 6.500 0',
  fire: 'M12 2c1 5 6 7 6 13a6 6 0 0 1-12 0c0-3 2-4 2-7 2 1 3 2 3 4 1-3 1-6 1-10z',
  firstaid: 'M3 7h18v13H3zM9 7V4h6v3M12 10v7M8.500 13.500h7',
  security: 'M12 2l8 3v6c0 6-4 9-8 11-4-2-8-5-8-11V5zM9 12l2 2 4-4',
  bike: 'M6 13a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM18 13a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM6 17l4-8h6l2 8M10 9l4 8M8 6h3',
  umbrella: 'M12 3a9 9 0 0 1 9 9H3a9 9 0 0 1 9-9zM12 12v7a2 2 0 0 0 4 0',
  box: 'M4 8l8-4 8 4-8 4zM4 8v8l8 4 8-4V8M12 12v8',
  cart: 'M4 3h2l2 12h11M7 7h13l-2 6H8M9 18a1.500 1.500 0 1 0 0 3 1.500 1.500 0 0 0 0-3zM17 18a1.500 1.500 0 1 0 0 3 1.500 1.500 0 0 0 0-3z',
  truck: 'M2 6h12v11H2zM14 10h5l3 4v3h-8M6 16a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM18 16a2 2 0 1 0 0 4 2 2 0 0 0 0-4z',
  clean: 'M15 2l-4 11M7 13h9l2 9H4zM9 17v5M13 17v5',
  gift: 'M4 11h16v10H4zM2 7h20v4H2zM12 7v14M12 7c-6 0-6-5-3-5 2 0 3 3 3 5zM12 7c6 0 6-5 3-5-2 0-3 3-3 5z'
} as const;
export type MaterialIconKey = keyof typeof MATERIAL_ICONS;

/** Order matters: the first match wins, so specific names come before general ones. */
const RULES: [RegExp, MaterialIconKey][] = [
  // names that would otherwise match a more general word further down
  [/kettlebell|(exercise|spin|under-desk) bike|stability balls|foam roller|balance board|walking pad/, 'fitness'], [/kettle barbecue/, 'cooking'], [/cnc router/, 'machine'],
  [/column floor lamp|light box/, 'lamp'], [/mug tree|pod coffee/, 'coffee'], [/tree stump/, 'table'], [/pod chair|waiting area/, 'chair'], [/stool, swivel|footrest/, 'stool'], [/robot arm/, 'robot'],
  [/pothos on pedestal|hydroponic|plant ladder|plant stand/, 'plant'], [/binocular|telescope/, 'camera'], [/bakery display|bar cart|mobile bar/, 'food'], [/storage bins/, 'box'], [/parts bin rack/, 'shelf'],
  [/video-conference cart/, 'screen'], [/box truck/, 'truck'], [/cable (cover|tray)/, 'power'], [/\bbooks\b|notebook stack|binders|file sorter/, 'book'], [/security desk/, 'security'],
  [/reception (desk|island)/, 'desk'], [/towel holder|tissue box/, 'clean'], [/hand dryer/, 'climate'], [/cat tree|dog/, 'pet'],
  [/first-aid|defibrillator|eyewash/, 'firstaid'], [/extinguisher|fire (safe|hose|alarm|pit|table)|fireplace|patio heater/, 'fire'],
  [/\b(dog|cat|pet)\b|beehive/, 'pet'], [/bicycle|\be?-?bikes?\b(?! helmet)|scooter|tricycle/, 'bike'],
  [/server rack|open rack|rack server|network (cabinet|switch)|hardware test rack|nas box|half-height rack/, 'server'],
  [/wi-fi|router/, 'wifi'], [/ups tower|power|electrical panel|docking|charging/, 'power'],
  [/security camera|badge reader|speed gate|key cabinet|intercom|visitor sign-in/, 'security'],
  [/stanchion|barrier|rope and post|railing|balustrade|pet gate|queue/, 'gate'],
  [/keyboard and mouse|mechanical keyboard|trackpad/, 'keyboard'],
  [/vr station|racing|console gaming|arcade|pinball|jukebox/, 'game'],
  [/piano|guitar|drum kit|digital keyboard|dj |karaoke|record player|vinyl|music production/, 'music'],
  [/speaker|microphone|soundbar|mixing desk|headphones|amplifier/, 'sound'],
  [/copier|printer|plotter|print station/, 'printer'], [/shredd|\bbin\b|waste|recycling|rubbish|e-waste|wastebasket|skip/, 'bin'],
  [/camera|webcam|photo b|teleprompter/, 'camera'], [/laptop|desktop tower/, 'laptop'],
  [/workstation|engineer station|trading desk|bench pod|desks face|desks in a row|desks with cable|pod, 3|pinwheel|streaming desk/, 'workstation'],
  [/display|video wall|signage|kiosk|monitor(?! bank)|screen on|projection|projector|led ticker|tv lounge|tablet on/, 'screen'],
  [/desk phone|phone hood/, 'phone'], [/phone booth|\bpod\b|booth\b|focus pod|sauna|carrel/, 'booth'],
  [/stair|ramp|riser, two|bleacher|tiered|amphitheatre/, 'stairs'], [/revolving door|door on rail|garage door|vestibule|lift front/, 'door'],
  [/column|post, i-beam|timber post|brick pier/, 'column'],
  [/whiteboard|glass board|pin board|kanban|flip chart|chalkboard/, 'board'],
  [/pendant|chandelier|ceiling light|led panel|track light|skylight|string lights|disco/, 'ceilinglight'],
  [/lamp|light|lantern|torchiere|uplighter|sconce|candle|neon/, 'lamp'],
  [/\bvase|flowers|tulip|orchid/, 'flower'],
  [/divider|partition|screen|privacy|baffle|acoustic (wall|foam|panel|totem)/, 'divider'],
  [/tree|hedge|palm|topiary|boxwood|bamboo/, 'tree'],
  [/fern|fig|plant|monstera|cactus|succulent|bonsai|terrarium|pothos|moss|herb|living wall|kokedama|vegetable/, 'plant'],
  [/shelf|shelving|bookcase|bookshelf|racking|magazine|brochure|rack, wall|pigeonhole|book cart/, 'shelf'],
  [/locker/, 'locker'], [/coat|garment|umbrellas? in|umbrella stand|shoe rack/, 'coat'],
  [/filing|lateral file|pedestal|drawer|plan chest|tool chest/, 'drawers'],
  [/fridge|freezer|cooler|ice machine|vending|kegerator/, 'fridge'],
  [/coffee table|console table/, 'table'], [/coffee|espresso|kettle|brewer|tea |teapot|mug|cup\b|airpots/, 'coffee'],
  [/\boven|\bhob\b|microwave|toaster|barbecue|grill|pizza oven/, 'cooking'], [/dishwasher|sink|basin|tap\b|bottle filler|fountain/, 'sink'],
  [/fruit|snack|cereal|cutlery|cake|bakery|catering|condiment|lunch|blender|pizza/, 'food'],
  [/toilet|urinal/, 'toilet'], [/shower|cold plunge/, 'shower'],
  [/ceiling fan|desk fan/, 'fan'], [/air-condition|radiator|heater|duct|thermostat|purifier|air purifier|sprinkler/, 'climate'],
  [/rug\b|carpet|mat\b|turf|floor (arrow|spot)|hazard stripe|decking|floor protection/, 'rug'],
  [/mirror/, 'mirror'], [/clock|hourglass/, 'clock'], [/curtain|blind\b/, 'curtain'],
  [/\bart\b|canvas|poster|gallery|mural|picture|wall hanging|sculpture|step-and-repeat/, 'art'],
  [/robot|drone/, 'robot'], [/sign\b|totem|banner|flag|arrow|wayfinding|exit|call point/, 'sign'],
  [/massage table|nap|cot\b|daybed|hammock|sun lounger/, 'bed'],
  [/sofa|couch|loveseat|chaise|lounge group|seating group|banquette/, 'sofa'],
  [/stool\b|pouf|ottoman|beanbag|cushion|balance-ball/, 'stool'],
  [/chair(?!s? with books)|recliner|seat for two/, 'chair'],
  [/truck|trolley|pallet jack/, 'truck'], [/\bcart\b|dolly|castors/, 'cart'],
  [/bench(?!top)/, 'bench'], [/desk\b/, 'desk'], [/table/, 'table'],
  [/crate|box|package|pallet|parcel/, 'box'], [/clean|vacuum|mop|bucket/, 'clean']
];
const SUB_ICONS: [RegExp, MaterialIconKey][] = [
  [/task chairs|guest|lounge chairs|armchairs/i, 'chair'], [/cabinet/i, 'cabinet'], [/wall art/i, 'art'], [/partitions/i, 'wall'], [/structure/i, 'column'],
  [/stairs/i, 'stairs'], [/entrances/i, 'door'], [/restroom/i, 'toilet'], [/heating/i, 'climate'], [/safety/i, 'security'], [/strength|cardio/i, 'fitness'], [/mats/i, 'rug'],
  [/robot/i, 'robot'], [/machines|3d print/i, 'machine'], [/electronics|workshop/i, 'tool'], [/game/i, 'game'], [/paper/i, 'pen'], [/personal/i, 'gift'],
  [/food|counter-top/i, 'food'], [/shade/i, 'umbrella'], [/stage|event/i, 'stage'], [/site kit/i, 'tool'], [/packing|crates/i, 'box'], [/screens/i, 'screen'], [/appliance/i, 'cooking'],
  [/lockers/i, 'locker'], [/bags/i, 'bag'], [/tables/i, 'table'], [/sofas/i, 'sofa'], [/poufs|stools/i, 'stool'], [/pendants|ceiling lights/i, 'ceilinglight'], [/lamps|wall lights/i, 'lamp'],
  [/planters|plants/i, 'plant'], [/trees/i, 'tree'], [/rugs|ground|floor graphics/i, 'rug'], [/mirrors/i, 'mirror'], [/displays|board/i, 'screen'], [/shelving/i, 'shelf'], [/coffee/i, 'coffee']
];
export const CATEGORY_ICONS: Record<string, MaterialIconKey> = {
  desks: 'desk', seating: 'chair', meeting: 'table', lounge: 'sofa', pods: 'booth', kitchen: 'fridge', storage: 'cabinet', tech: 'screen', accessories: 'keyboard', plants: 'plant',
  lighting: 'lamp', decor: 'art', reception: 'sign', wellness: 'fitness', play: 'game', lab: 'lab', fixtures: 'door', outdoor: 'umbrella', moving: 'box'
};
/** The library's front page: every catalogue category appears in exactly one group (checked by a test). */
export const GROUPS: { name: string; cats: string[] }[] = [
  { name: 'Work', cats: ['desks', 'seating', 'meeting', 'pods', 'accessories'] },
  { name: 'Technology & labs', cats: ['tech', 'lab'] },
  { name: 'Storage & building', cats: ['storage', 'fixtures', 'moving'] },
  { name: 'Comfort & food', cats: ['lounge', 'kitchen', 'reception'] },
  { name: 'Ambience', cats: ['plants', 'lighting', 'decor'] },
  { name: 'Leisure & outdoor', cats: ['wellness', 'play', 'outdoor'] }
];

const cache = new Map<string, MaterialIconKey>();
export function materialIcon(e: { id: string; name: string; sub?: string; cat: string }): MaterialIconKey {
  let k = cache.get(e.id);
  if (!k) {
    const name = e.name.toLowerCase();
    k = RULES.find(([re]) => re.test(name))?.[1] ?? subIcon(e.sub ?? '', e.cat);
    cache.set(e.id, k);
  }
  return k;
}
export function subIcon(sub: string, cat: string): MaterialIconKey {
  return SUB_ICONS.find(([re]) => re.test(sub))?.[1] ?? CATEGORY_ICONS[cat] ?? 'box';
}
