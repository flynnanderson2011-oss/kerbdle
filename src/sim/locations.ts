/**
 * The 20 location types. Each kit says how a track in that place is laid out
 * (terrain, road, features, hazards, obstacles) and what fills the world
 * around it (buildings, trees, landmarks, small props) plus its colours.
 *
 * Everything here is plain data so the generator stays deterministic.
 * Colours are only used by the renderer.
 */

export type LocationId =
  | 'suburbs' | 'cbd' | 'laneways' | 'parklands' | 'beach' | 'harbour' | 'industrial' | 'carpark'
  | 'countrytown' | 'farmland' | 'mountain' | 'rainforest' | 'outback' | 'alpine' | 'campus'
  | 'stadium' | 'airport' | 'themepark' | 'station' | 'neon';

export type RoadType = 'asphalt' | 'concrete' | 'dirt' | 'snow' | 'brick' | 'boardwalk' | 'redDirt';
export type HazardType = 'sand' | 'gravel' | 'wet' | 'ice' | 'dirt' | 'puddle';
export type ObstacleType = 'boomGate' | 'slidingGate' | 'train' | 'swingSign';
export type TimeOfDay = 'morning' | 'midday' | 'sunset' | 'night';

/** [kind, weight] */
type W = [string, number][];

export interface LocationKit {
  id: LocationId;
  label: string;
  names: string[];
  terrain: { amp: number; scale: number };
  roadWidth: [number, number];
  roadType: RoadType;
  times: TimeOfDay[];
  /** how twisty: max heading change per control point (radians) */
  turn: number;
  /** control point spacing [min, max] metres */
  step: [number, number];
  /** buildings facing the road */
  frontage: { kinds: W; setback: [number, number]; spacing: number; chance: number };
  /** things scattered across the map */
  scatter: { kinds: W; count: number; minClear: number };
  /** small props at the road edge (lights, bins, cones…) */
  roadside: { kinds: W; spacing: number };
  /** 0–3 big landmarks placed near the course */
  landmarks: string[];
  hazards: HazardType[];
  obstacles: ObstacleType[];
  features: { jump: number; overpass: number; boosts: number; branch: number };
  water: 'none' | 'creek' | 'beach' | 'harbour' | 'lake';
  palette: {
    skyTop: number; skyHorizon: number; fog: number;
    grassA: number; grassB: number; grassDry: number; dirt: number;
    walls: number[]; roofs: number[]; leaves: number[];
    accents: string[];
  };
}

const SUBURB_WALLS = [0xc2674a, 0xe7dcc4, 0xa9c3cf, 0xa8b89a, 0xefece6, 0xd9b48f, 0xb7a28c];
const ROOFS = [0xb2553a, 0x4a4f57, 0x7a7f86, 0x8c4a3a, 0x5c6b73];
const LEAVES = [0x4f8f3e, 0x6aa346, 0x3f7a3a, 0x5c9a48];
const ACCENTS = ['#ff5a1f', '#ffb000', '#00b3a4', '#e6007e', '#2f6bff', '#d7263d'];

const base = {
  skyTop: 0x4f8fd6, skyHorizon: 0xd9e6ee, fog: 0xcfdde6,
  grassA: 0x7fb24f, grassB: 0x93bf58, grassDry: 0xb5b862, dirt: 0x9a7b55,
  walls: SUBURB_WALLS, roofs: ROOFS, leaves: LEAVES, accents: ACCENTS,
};

export const LOCATIONS: Record<LocationId, LocationKit> = {
  suburbs: {
    id: 'suburbs', label: 'Suburbs',
    names: ['Wattle Grove', 'Banksia Heights', 'Grevillea Park', 'Kurrajong Rise', 'Jacaranda Downs', 'Bottlebrush Vale', 'Acacia Ridge', 'Tallowood Estate'],
    terrain: { amp: 9, scale: 210 }, roadWidth: [10, 12], roadType: 'asphalt', times: ['morning', 'midday', 'sunset'],
    turn: 0.75, step: [34, 52],
    frontage: { kinds: [['house', 6], ['shop', 1]], setback: [13, 17], spacing: 18, chance: 0.95 },
    scatter: { kinds: [['tree:round', 3], ['tree:gum', 3], ['tree:pine', 1], ['bush', 3], ['rock', 1]], count: 420, minClear: 8 },
    roadside: { kinds: [['light', 3], ['bin', 4], ['letterbox', 2]], spacing: 22 },
    landmarks: ['playground'],
    hazards: ['wet'], obstacles: [],
    features: { jump: 0.6, overpass: 0.1, boosts: 1, branch: 0.3 },
    water: 'creek', palette: { ...base },
  },
  cbd: {
    id: 'cbd', label: 'City Centre',
    names: ['Collins Quarter', 'King Street', 'Market Square', 'George Precinct', 'Queens Plaza', 'Flinders Central'],
    terrain: { amp: 2, scale: 300 }, roadWidth: [14, 17], roadType: 'asphalt', times: ['midday', 'sunset', 'morning'],
    turn: 1.2, step: [40, 70],
    frontage: { kinds: [['tower', 5], ['apartment', 3], ['shop', 1]], setback: [12, 16], spacing: 26, chance: 1 },
    scatter: { kinds: [['tower', 4], ['apartment', 3], ['tree:round', 1]], count: 160, minClear: 16 },
    roadside: { kinds: [['trafficlight', 2], ['busstop', 1], ['light', 3], ['bench', 1]], spacing: 24 },
    landmarks: ['plaza'],
    hazards: ['wet'], obstacles: ['boomGate'],
    features: { jump: 0.25, overpass: 0.55, boosts: 2, branch: 0.2 },
    water: 'none',
    palette: { ...base, grassA: 0x8aa765, grassB: 0x95ae6e, walls: [0x9fb4c4, 0x7d8a96, 0xc9cfd4, 0x5f6f7c, 0xb9a58c, 0xd8d2c4], roofs: [0x4a4f57, 0x6b737c] },
  },
  laneways: {
    id: 'laneways', label: 'Inner-city Laneways',
    names: ['Hosier Lane', 'Degraves Way', 'Brick Alley', 'Fitzroy Back Lanes', 'Rutledge Lane', 'Centre Place'],
    terrain: { amp: 3, scale: 200 }, roadWidth: [7, 8.5], roadType: 'brick', times: ['sunset', 'night', 'midday'],
    turn: 1.45, step: [26, 40],
    frontage: { kinds: [['terrace', 5], ['shop', 2], ['apartment', 1]], setback: [5.5, 7], spacing: 11, chance: 1 },
    scatter: { kinds: [['apartment', 3], ['terrace', 4]], count: 260, minClear: 9 },
    roadside: { kinds: [['bin', 3], ['crate', 2], ['stringlight', 3], ['bench', 1]], spacing: 14 },
    landmarks: [],
    hazards: ['puddle', 'wet'], obstacles: ['swingSign'],
    features: { jump: 0.2, overpass: 0.1, boosts: 1, branch: 0.6 },
    water: 'none',
    palette: { ...base, grassA: 0x6f8a55, grassB: 0x7d9660, walls: [0x9c4a35, 0xb85c3e, 0x7a3b2e, 0xc98b65, 0x8b8178, 0x5e6b70], roofs: [0x3f4449, 0x5a5f64] },
  },
  parklands: {
    id: 'parklands', label: 'Parklands',
    names: ['Riverside Gardens', 'Kingfisher Park', 'Lilly Pilly Reserve', 'Botanic Loop', 'Ironbark Commons', 'Duck Pond Park'],
    terrain: { amp: 8, scale: 170 }, roadWidth: [8, 10], roadType: 'asphalt', times: ['morning', 'midday', 'sunset'],
    turn: 1.15, step: [28, 44],
    frontage: { kinds: [['shelter', 2], ['tree:round', 6], ['tree:gum', 4]], setback: [9, 16], spacing: 14, chance: 0.8 },
    scatter: { kinds: [['tree:round', 5], ['tree:gum', 4], ['bush', 4], ['rock', 1], ['bench', 1]], count: 620, minClear: 6 },
    roadside: { kinds: [['bench', 2], ['light', 2], ['bin', 1]], spacing: 26 },
    landmarks: ['fountain', 'playground'],
    hazards: ['gravel', 'wet'], obstacles: [],
    features: { jump: 0.5, overpass: 0.15, boosts: 1, branch: 0.6 },
    water: 'lake', palette: { ...base, grassA: 0x74b04a, grassB: 0x88c05a },
  },
  beach: {
    id: 'beach', label: 'Beachfront',
    names: ['Coolum Esplanade', 'Seabreeze Parade', 'Mermaid Point', 'Burleigh Front', 'Pelican Beach', 'Shelly Bay'],
    terrain: { amp: 5, scale: 220 }, roadWidth: [10, 12], roadType: 'asphalt', times: ['morning', 'midday', 'sunset'],
    turn: 0.7, step: [36, 56],
    frontage: { kinds: [['house', 2], ['shop', 2], ['apartment', 2], ['tree:palm', 4]], setback: [12, 18], spacing: 17, chance: 0.9 },
    scatter: { kinds: [['tree:palm', 5], ['bush', 2], ['rock', 2]], count: 280, minClear: 8 },
    roadside: { kinds: [['tree:palm', 3], ['light', 2], ['bench', 1]], spacing: 20 },
    landmarks: ['lifeguard', 'surfclub'],
    hazards: ['sand', 'sand'], obstacles: [],
    features: { jump: 0.55, overpass: 0.1, boosts: 1, branch: 0.25 },
    water: 'beach',
    palette: { ...base, skyTop: 0x3f8fe0, skyHorizon: 0xe2eef2, grassA: 0x9cbf62, grassB: 0xb7c77a, grassDry: 0xd9c98f, dirt: 0xd8c08a, walls: [0xf2efe6, 0x9fd3d6, 0xf2c3a0, 0xe7dcc4, 0xbfe0c9] },
  },
  harbour: {
    id: 'harbour', label: 'Harbour',
    names: ['Harbourside', 'Wharf 7', 'Pyrmont Quay', 'Circular Wharf', 'Barangaroo Pier', 'Fisherman’s Dock'],
    terrain: { amp: 3, scale: 260 }, roadWidth: [11, 13], roadType: 'concrete', times: ['morning', 'midday', 'sunset'],
    turn: 0.9, step: [36, 58],
    frontage: { kinds: [['container', 5], ['warehouse', 2], ['shed', 1]], setback: [10, 16], spacing: 16, chance: 0.9 },
    scatter: { kinds: [['container', 5], ['warehouse', 2]], count: 220, minClear: 10 },
    roadside: { kinds: [['bollard', 4], ['light', 2]], spacing: 16 },
    landmarks: ['crane', 'crane', 'ferry'],
    hazards: ['wet', 'puddle'], obstacles: ['boomGate', 'slidingGate'],
    features: { jump: 0.7, overpass: 0.2, boosts: 2, branch: 0.2 },
    water: 'harbour',
    palette: { ...base, grassA: 0x8a9a70, grassB: 0x98a47a, walls: [0xc94f3a, 0x2f6fa8, 0x3a8f5a, 0xe0a13a, 0x7a7f86, 0xd9d4c7], roofs: [0x7a7f86, 0x5c6b73] },
  },
  industrial: {
    id: 'industrial', label: 'Industrial Estate',
    names: ['Steelworks Road', 'Depot Drive', 'Forge Park', 'Freight Lane', 'Boilermaker Estate', 'Smelter Way'],
    terrain: { amp: 4, scale: 240 }, roadWidth: [11, 14], roadType: 'concrete', times: ['morning', 'midday', 'sunset'],
    turn: 1.0, step: [38, 60],
    frontage: { kinds: [['warehouse', 6], ['shed', 2], ['container', 1]], setback: [14, 20], spacing: 28, chance: 0.95 },
    scatter: { kinds: [['warehouse', 3], ['container', 3], ['pallets', 2], ['bush', 1]], count: 200, minClear: 12 },
    roadside: { kinds: [['fence', 4], ['light', 2], ['cone', 2]], spacing: 14 },
    landmarks: ['chimney'],
    hazards: ['gravel', 'puddle'], obstacles: ['slidingGate', 'boomGate'],
    features: { jump: 0.75, overpass: 0.3, boosts: 2, branch: 0.3 },
    water: 'none',
    palette: { ...base, grassA: 0x8f9a63, grassB: 0x9fa66d, grassDry: 0xb3a56e, walls: [0xb9b4aa, 0x8c96a0, 0x6f7b86, 0xc9b28a, 0x9a8f80], roofs: [0x7a7f86, 0x5c6b73, 0x9aa3ab] },
  },
  carpark: {
    id: 'carpark', label: 'Shopping Centre Car Park',
    names: ['Westfield Levels', 'Plaza Car Park', 'Marketfair Decks', 'Level P3', 'Centro Parking', 'Mall Rooftop'],
    terrain: { amp: 1, scale: 300 }, roadWidth: [10, 12], roadType: 'concrete', times: ['midday', 'sunset', 'night'],
    turn: 1.5, step: [30, 46],
    frontage: { kinds: [['parkedCar', 6], ['trolleybay', 1], ['pillar', 2]], setback: [7, 10], spacing: 6, chance: 0.85 },
    scatter: { kinds: [['parkedCar', 6], ['mall', 1], ['light', 1]], count: 260, minClear: 8 },
    roadside: { kinds: [['light', 2], ['cone', 2], ['trolleybay', 1]], spacing: 20 },
    landmarks: ['mall'],
    hazards: ['puddle'], obstacles: ['boomGate', 'boomGate'],
    features: { jump: 0.45, overpass: 0.85, boosts: 2, branch: 0.2 },
    water: 'none',
    palette: { ...base, grassA: 0x8aa765, grassB: 0x95ae6e, walls: [0xd9d4c7, 0xbfb9ad, 0x9fa6ad], roofs: [0x7a7f86] },
  },
  countrytown: {
    id: 'countrytown', label: 'Country Town',
    names: ['Gundagai Main St', 'Bourke Street Row', 'Mudgee Crossing', 'Dubbo Way', 'Wattle Flat', 'Ironstone Creek'],
    terrain: { amp: 6, scale: 260 }, roadWidth: [12, 15], roadType: 'asphalt', times: ['morning', 'midday', 'sunset'],
    turn: 0.55, step: [44, 70],
    frontage: { kinds: [['terrace', 3], ['pub', 1], ['shop', 3], ['house', 2]], setback: [11, 14], spacing: 15, chance: 0.75 },
    scatter: { kinds: [['tree:gum', 5], ['silo', 1], ['shed', 1], ['bush', 2]], count: 300, minClear: 10 },
    roadside: { kinds: [['light', 2], ['bench', 1], ['fence', 2]], spacing: 26 },
    landmarks: ['silo', 'silo'],
    hazards: ['gravel', 'dirt'], obstacles: ['train'],
    features: { jump: 0.55, overpass: 0.1, boosts: 1, branch: 0.2 },
    water: 'creek',
    palette: { ...base, grassA: 0xa5b05f, grassB: 0xb5b86a, grassDry: 0xc9b978, walls: [0xe7dcc4, 0xc98b65, 0xb7a28c, 0xefece6, 0x9c4a35], roofs: [0x8c969e, 0xb2553a, 0x7a7f86] },
  },
  farmland: {
    id: 'farmland', label: 'Farmland',
    names: ['Paddock Run', 'Haybale Hill', 'Merino Downs', 'Windmill Flat', 'Cattle Creek', 'Wheatbelt Road'],
    terrain: { amp: 11, scale: 280 }, roadWidth: [9, 11], roadType: 'dirt', times: ['morning', 'midday', 'sunset'],
    turn: 0.8, step: [40, 64],
    frontage: { kinds: [['haybale', 4], ['fence', 4], ['tree:gum', 2]], setback: [8, 14], spacing: 14, chance: 0.75 },
    scatter: { kinds: [['haybale', 4], ['tree:gum', 3], ['barn', 1], ['shed', 1], ['cow', 2], ['windmill', 1]], count: 300, minClear: 9 },
    roadside: { kinds: [['fence', 5], ['letterbox', 1]], spacing: 18 },
    landmarks: ['barn', 'windmill'],
    hazards: ['gravel', 'dirt', 'puddle'], obstacles: ['train'],
    features: { jump: 0.65, overpass: 0.05, boosts: 1, branch: 0.3 },
    water: 'creek',
    palette: { ...base, grassA: 0xa3b55a, grassB: 0xc2b863, grassDry: 0xd4bd6a, dirt: 0xa5845a, walls: [0xb35a3c, 0xd9d4c7, 0x8c4a3a], roofs: [0x8c969e, 0x7a7f86] },
  },
  mountain: {
    id: 'mountain', label: 'Mountain Pass',
    names: ['Eagle Hawk Pass', 'Razorback Climb', 'Cloud Gap', 'Switchback Saddle', 'Lyrebird Summit', 'Devil’s Elbow'],
    terrain: { amp: 34, scale: 240 }, roadWidth: [9, 11], roadType: 'asphalt', times: ['morning', 'midday', 'sunset'],
    turn: 1.55, step: [30, 46],
    frontage: { kinds: [['rock', 4], ['tree:pine', 5], ['guardrail', 3]], setback: [7, 12], spacing: 12, chance: 0.8 },
    scatter: { kinds: [['tree:pine', 6], ['rock', 4], ['tree:gum', 2]], count: 520, minClear: 8 },
    roadside: { kinds: [['guardrail', 3], ['sign', 1]], spacing: 16 },
    landmarks: ['lookout'],
    hazards: ['gravel', 'wet'], obstacles: [],
    features: { jump: 0.35, overpass: 0.3, boosts: 1, branch: 0.1 },
    water: 'none',
    palette: { ...base, skyTop: 0x4a86cc, grassA: 0x6f9a4f, grassB: 0x7fa65a, grassDry: 0x9fa36a, dirt: 0x8a7258, leaves: [0x3f6e3a, 0x4f7f43] },
  },
  rainforest: {
    id: 'rainforest', label: 'Rainforest',
    names: ['Daintree Track', 'Lamington Loop', 'Fern Gully', 'Mossman Gorge', 'Cassowary Run', 'Misty Creek'],
    terrain: { amp: 16, scale: 180 }, roadWidth: [7.5, 9], roadType: 'asphalt', times: ['morning', 'midday'],
    turn: 1.3, step: [26, 40],
    frontage: { kinds: [['tree:jungle', 6], ['fern', 5]], setback: [6, 10], spacing: 8, chance: 0.95 },
    scatter: { kinds: [['tree:jungle', 6], ['fern', 5], ['rock', 1]], count: 900, minClear: 5 },
    roadside: { kinds: [['fern', 4], ['sign', 1]], spacing: 10 },
    landmarks: ['waterfall'],
    hazards: ['wet', 'puddle', 'dirt'], obstacles: [],
    features: { jump: 0.6, overpass: 0.25, boosts: 1, branch: 0.25 },
    water: 'creek',
    palette: { ...base, skyTop: 0x86a9b8, skyHorizon: 0xcfdcd6, fog: 0xc3d3cc, grassA: 0x3f7a3a, grassB: 0x4f8a42, grassDry: 0x6a8a4a, dirt: 0x6b5234, leaves: [0x2f6a34, 0x3f7a3a, 0x24572c] },
  },
  outback: {
    id: 'outback', label: 'Desert Outback',
    names: ['Red Centre Run', 'Spinifex Flats', 'Coober Track', 'Uluru Road', 'Dingo Creek', 'Roadhouse Straight'],
    terrain: { amp: 7, scale: 300 }, roadWidth: [10, 13], roadType: 'redDirt', times: ['morning', 'midday', 'sunset'],
    turn: 0.6, step: [48, 74],
    frontage: { kinds: [['spinifex', 5], ['rock', 3], ['tree:desert', 2]], setback: [8, 16], spacing: 16, chance: 0.6 },
    scatter: { kinds: [['spinifex', 6], ['rock', 3], ['tree:desert', 2], ['boulder', 1]], count: 380, minClear: 8 },
    roadside: { kinds: [['marker', 4], ['sign', 1]], spacing: 30 },
    landmarks: ['roadhouse', 'roadtrain', 'mesa'],
    hazards: ['sand', 'gravel', 'dirt'], obstacles: [],
    features: { jump: 0.6, overpass: 0.05, boosts: 2, branch: 0.2 },
    water: 'none',
    palette: { ...base, skyTop: 0x2f7fd6, skyHorizon: 0xf0e0c8, fog: 0xe8d3b6, grassA: 0xc4683a, grassB: 0xb85c32, grassDry: 0xd08a4a, dirt: 0xa64a24, walls: [0xe7dcc4, 0xd9d4c7], roofs: [0x8c969e], leaves: [0x8a9a5a, 0x9aa36a] },
  },
  alpine: {
    id: 'alpine', label: 'Snowy Alpine Village',
    names: ['Thredbo Village', 'Perisher Run', 'Falls Creek', 'Hotham Heights', 'Snowgum Lodge', 'Charlotte Pass'],
    terrain: { amp: 22, scale: 220 }, roadWidth: [8.5, 10.5], roadType: 'snow', times: ['morning', 'midday', 'sunset'],
    turn: 1.2, step: [30, 48],
    frontage: { kinds: [['lodge', 4], ['tree:snowpine', 5], ['snowbank', 3]], setback: [9, 15], spacing: 14, chance: 0.9 },
    scatter: { kinds: [['tree:snowpine', 7], ['rock', 2], ['snowbank', 2]], count: 520, minClear: 7 },
    roadside: { kinds: [['snowpole', 4], ['light', 1]], spacing: 18 },
    landmarks: ['chairlift', 'chairlift'],
    hazards: ['ice', 'ice'], obstacles: [],
    features: { jump: 0.55, overpass: 0.15, boosts: 1, branch: 0.2 },
    water: 'none',
    palette: { ...base, skyTop: 0x5a8fd0, skyHorizon: 0xe8eef4, fog: 0xdfe7ee, grassA: 0xeef2f5, grassB: 0xdfe6ec, grassDry: 0xd0d9e0, dirt: 0x9aa3ab, walls: [0x8c5a3a, 0xb07a4a, 0xe7dcc4, 0x6b4f3a], roofs: [0x3f4449, 0x8c4a3a], leaves: [0x2f5e3a, 0x3a6b42] },
  },
  campus: {
    id: 'campus', label: 'University Campus',
    names: ['Sandstone Quad', 'Union Lawn', 'Library Walk', 'Science Precinct', 'Great Court', 'Oval Drive'],
    terrain: { amp: 4, scale: 220 }, roadWidth: [8, 10], roadType: 'brick', times: ['morning', 'midday', 'sunset'],
    turn: 1.2, step: [30, 46],
    frontage: { kinds: [['lecture', 4], ['tree:round', 3], ['bikerack', 1]], setback: [12, 18], spacing: 22, chance: 0.9 },
    scatter: { kinds: [['lecture', 2], ['tree:round', 4], ['tree:gum', 2], ['bench', 1]], count: 340, minClear: 10 },
    roadside: { kinds: [['light', 2], ['bench', 2], ['bikerack', 1]], spacing: 20 },
    landmarks: ['clocktower', 'oval'],
    hazards: ['wet', 'gravel'], obstacles: ['boomGate'],
    features: { jump: 0.4, overpass: 0.2, boosts: 1, branch: 0.6 },
    water: 'lake',
    palette: { ...base, walls: [0xd9b48f, 0xc9a77a, 0xe7dcc4, 0xb7a28c], roofs: [0x8c4a3a, 0x5c6b73] },
  },
  stadium: {
    id: 'stadium', label: 'Sports Stadium Precinct',
    names: ['Olympic Boulevard', 'Gabba Gates', 'Members Concourse', 'Grandstand Drive', 'Stadium Loop', 'Gate 14'],
    terrain: { amp: 2, scale: 300 }, roadWidth: [12, 15], roadType: 'concrete', times: ['midday', 'sunset', 'night'],
    turn: 0.9, step: [40, 62],
    frontage: { kinds: [['light', 1], ['fence', 3], ['parkedCar', 3], ['stall', 1]], setback: [9, 13], spacing: 10, chance: 0.7 },
    scatter: { kinds: [['parkedCar', 4], ['tree:round', 2], ['stall', 1]], count: 260, minClear: 9 },
    roadside: { kinds: [['floodlight', 1], ['bollard', 3], ['fence', 2]], spacing: 24 },
    landmarks: ['stadium'],
    hazards: ['wet'], obstacles: ['boomGate'],
    features: { jump: 0.45, overpass: 0.45, boosts: 2, branch: 0.3 },
    water: 'none',
    palette: { ...base, walls: [0xd9d4c7, 0x9fa6ad, 0x5f6f7c], roofs: [0x7a7f86] },
  },
  airport: {
    id: 'airport', label: 'Airport',
    names: ['Terminal Drive', 'Apron Service Rd', 'Runway 34 Perimeter', 'Departures Loop', 'Hangar Row', 'Taxiway Bravo'],
    terrain: { amp: 1.5, scale: 300 }, roadWidth: [13, 16], roadType: 'concrete', times: ['morning', 'midday', 'sunset', 'night'],
    turn: 0.6, step: [50, 80],
    frontage: { kinds: [['hangar', 3], ['terminal', 1], ['light', 2]], setback: [16, 26], spacing: 46, chance: 0.6 },
    scatter: { kinds: [['plane', 2], ['hangar', 1], ['bush', 1]], count: 80, minClear: 24 },
    roadside: { kinds: [['runwaylight', 5], ['sign', 1]], spacing: 12 },
    landmarks: ['tower', 'plane'],
    hazards: ['wet'], obstacles: ['boomGate'],
    features: { jump: 0.35, overpass: 0.4, boosts: 3, branch: 0.2 },
    water: 'none',
    palette: { ...base, grassA: 0x8fae5a, grassB: 0x9cb866, walls: [0xd9d4c7, 0xbfc8cf, 0x9fa6ad], roofs: [0x7a7f86, 0xc9cfd4] },
  },
  themepark: {
    id: 'themepark', label: 'Theme Park',
    names: ['Dreamworld Row', 'Castle Way', 'Thrill Alley', 'Carousel Court', 'Rollercoaster Ridge', 'Fairground Lane'],
    terrain: { amp: 4, scale: 200 }, roadWidth: [9, 11], roadType: 'brick', times: ['midday', 'sunset', 'night'],
    turn: 1.3, step: [28, 44],
    frontage: { kinds: [['stall', 4], ['tree:round', 2], ['queue', 2], ['balloon', 1]], setback: [8, 12], spacing: 12, chance: 0.95 },
    scatter: { kinds: [['stall', 3], ['tree:round', 3], ['bush', 2], ['ride', 1]], count: 300, minClear: 8 },
    roadside: { kinds: [['light', 2], ['bench', 2], ['bin', 1]], spacing: 16 },
    landmarks: ['castle', 'ferris', 'coaster'],
    hazards: ['wet'], obstacles: ['swingSign'],
    features: { jump: 0.5, overpass: 0.35, boosts: 2, branch: 0.55 },
    water: 'lake',
    palette: { ...base, walls: [0xff6f61, 0xffd166, 0x06d6a0, 0x4cc9f0, 0xf72585, 0xf3f1ec], roofs: [0xd7263d, 0x2f6bff, 0xffb000] },
  },
  station: {
    id: 'station', label: 'Train Station and Rail Yard',
    names: ['Central Platform', 'Roma Street Yard', 'Junction Sidings', 'Southern Cross Yard', 'Freight Junction', 'Platform 9'],
    terrain: { amp: 3, scale: 240 }, roadWidth: [10, 13], roadType: 'concrete', times: ['morning', 'midday', 'sunset'],
    turn: 0.85, step: [36, 56],
    frontage: { kinds: [['carriage', 4], ['platform', 2], ['shed', 1]], setback: [10, 16], spacing: 26, chance: 0.85 },
    scatter: { kinds: [['carriage', 4], ['warehouse', 1], ['container', 2], ['bush', 1]], count: 180, minClear: 12 },
    roadside: { kinds: [['light', 2], ['fence', 3], ['sign', 1]], spacing: 18 },
    landmarks: ['footbridge'],
    hazards: ['gravel', 'wet'], obstacles: ['train', 'train', 'boomGate'],
    features: { jump: 0.55, overpass: 0.5, boosts: 2, branch: 0.3 },
    water: 'none',
    palette: { ...base, grassA: 0x8a9a62, grassB: 0x98a06c, walls: [0xe0a13a, 0x2f6fa8, 0xb9b4aa, 0xc94f3a], roofs: [0x7a7f86] },
  },
  neon: {
    id: 'neon', label: 'Night City',
    names: ['Neon Strip', 'Chinatown Nights', 'Kings Cross', 'Fortitude Valley', 'Electric Avenue', 'Midnight Mile'],
    terrain: { amp: 2, scale: 300 }, roadWidth: [11, 14], roadType: 'asphalt', times: ['night'],
    turn: 1.2, step: [32, 52],
    frontage: { kinds: [['neonblock', 5], ['tower', 2], ['apartment', 2]], setback: [10, 14], spacing: 16, chance: 1 },
    scatter: { kinds: [['tower', 4], ['apartment', 3], ['neonblock', 2]], count: 200, minClear: 14 },
    roadside: { kinds: [['neonsign', 3], ['light', 2], ['billboard', 1]], spacing: 16 },
    landmarks: ['billboard', 'billboard'],
    hazards: ['wet', 'puddle'], obstacles: ['swingSign'],
    features: { jump: 0.35, overpass: 0.6, boosts: 2, branch: 0.3 },
    water: 'none',
    palette: { ...base, skyTop: 0x0b1024, skyHorizon: 0x1c2448, fog: 0x161c38, grassA: 0x2a3340, grassB: 0x323c4a, grassDry: 0x3a4250, dirt: 0x2a2e36, walls: [0x1f2633, 0x2a3242, 0x343c4e, 0x161b26], roofs: [0x11161c], accents: ['#ff2bd6', '#00e5ff', '#ffe600', '#7cff4f'] },
  },
};

export const LOCATION_IDS = Object.keys(LOCATIONS) as LocationId[];

export const MUTATORS = ['rain', 'night', 'fog', 'lowgrav', 'mirror'] as const;
export type Mutator = (typeof MUTATORS)[number] | 'none';
export const MUTATOR_LABELS: Record<Mutator, string> = {
  none: 'No mutator', rain: 'Rain', night: 'Night', fog: 'Fog', lowgrav: 'Low gravity', mirror: 'Mirror',
};
