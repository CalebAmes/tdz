// AKARI (灯) — stands in for opencode sessions: a paper lantern that came alive, one eye, a red
// tassel, no feet: it hangs in the air. Told apart by the round ribbed body under a ring; its
// signature motion is the slow float with the tassel swinging after it.
//
// Built from cels (see types.ts). Edit a grid, then: npm run sprites
import { INKS } from './palette.ts';
import type { Layer, SpriteSource } from './types.ts';

/** The lantern in the air: dy is how far it has sunk from its highest point. */
const afloat = (body: string, eye: string, tassel: string, dy = 0): Layer[] => [
  ['shadow', 9, 27],
  ['ring', 11, 1 + dy],
  ['capTop', 10, 4 + dy],
  [body, 6, 6 + dy],
  ['capBottom', 10, 19 + dy],
  [tassel, 12, 21 + dy],
  [eye, 11, 10 + dy],
];

export const akari: SpriteSource = {
  name: 'akari',
  size: 28,
  palette: {
    ...INKS,
    o: '#ff5c8a', // lantern paper (hot pink)
  },
  cels: {
    ring: ['.MMMM.', 'M....M', 'M....M'],
    capTop: ['kkkkkkkk', 'kMmmmmMk'],
    capBottom: ['kMmmmmMk', 'kkkkkkkk'],
    body: [
      '....kkkkkkkk....',
      '..kkgooooooGkk..',
      '.kgooooooooooGk.',
      'kGGGGGGGGGGGGGGk',
      'kgoooooooooooGGk',
      'kgoooooooooooGGk',
      'kGGGGGGGGGGGGGGk',
      'kgoooooooooooGGk',
      'kgoooooooooooGGk',
      'kGGGGGGGGGGGGGGk',
      '.kgooooooooooGk.',
      '..kkGooooooGkk..',
      '....kkkkkkkk....',
    ],
    // the flame turned up: the same paper, lit from inside
    bodyLit: [
      '....kkkkkkkk....',
      '..kkcggggggokk..',
      '.kcggggggggggok.',
      'koooooooooooooGk',
      'kcgggggggggggook',
      'kcggggccccgggook',
      'koooooooooooooGk',
      'kcggggccccgggook',
      'kcgggggggggggook',
      'koooooooooooooGk',
      '.kcggggggggggok.',
      '..kkoggggggokk..',
      '....kkkkkkkk....',
    ],
    // the flame turned down for the night
    bodyDim: [
      '....kkkkkkkk....',
      '..kkoGGGGGGhkk..',
      '.koGGGGGGGGGGhk.',
      'khhhhhhhhhhhhhhk',
      'koGGGGGGGGGGGhhk',
      'koGGGGGGGGGGGhhk',
      'khhhhhhhhhhhhhhk',
      'koGGGooooooGGhhk',
      'koGGGGGGGGGGGhhk',
      'khhhhhhhhhhhhhhk',
      '.koGGGGGGGGGGhk.',
      '..kkhGGGGGGhkk..',
      '....kkkkkkkk....',
    ],
    shadow: ['.SssssssS.'],
    shadowNear: ['SssssssssS'],
    eye: ['.cccc.', 'cckkcc', 'cckkcc', '.cccc.'],
    eyeLeft: ['.cccc.', 'ckkccc', 'ckkccc', '.cccc.'],
    eyeRight: ['.cccc.', 'ccckkc', 'ccckkc', '.cccc.'],
    eyeShut: ['......', '......', 'kkkkkk', '......'],
    eyeHard: ['......', 'kkkkkk', 'cckkcc', '.cccc.'],
    eyeAmber: ['.aaaa.', 'aAkkaa', 'aakkaa', '.aaaa.'],
    eyeGlad: ['......', '.cccc.', 'c....c', '......'],
    tassel: ['.H.', '.H.', 'HLH', 'HHH', 'h.h'],
    tasselLeft: ['..H.', '.H..', 'HLH.', 'HHH.', 'h.h.'],
    tasselRight: ['.H..', '..H.', '.HLH', '.HHH', '.h.h'],
    tasselRest: ['.kkkkk', 'kHLHHh', '.kkkkk'],
    ember: ['a'],
    emberHot: ['c'],
    bang: ['kkkk', 'kaAk', 'kaAk', 'kaak', 'kaak', 'kkkk', 'kaak', 'kkkk'],
    // starting: it arrives folded flat, as paper lanterns are kept, and opens
    folded: ['..kkkkkkkkkkkk..', 'kGGGGGGGGGGGGGGk', '..kkkkkkkkkkkk..'],
    half: [
      '....kkkkkkkk....',
      '..kkgooooooGkk..',
      'kGGGGGGGGGGGGGGk',
      'kgoooooooooooGGk',
      'kGGGGGGGGGGGGGGk',
      '..kkGooooooGkk..',
      '....kkkkkkkk....',
    ],
    // dead: folded for good, the flame out
    foldedDead: ['..kkkkkkkkkkkk..', '.kDDDDDrDrDDDdk.', 'kDDDDDDDrDDDDddk', 'kddddddrdrddddek', '.kkkkkkkkkkkkkk.'],
    capDead: ['kkkkkkkk', 'kDDDDddk'],
    tasselDead: ['kkkkkk', 'kdDddk', 'kkkkkk'],
    shadowDead: ['zzzzzzzzzzzzzzzzzz'],
    wisp: ['D'],
  },
  animations: {
    idle: {
      fps: 4,
      frames: [
        afloat('body', 'eye', 'tassel', 0),
        afloat('body', 'eye', 'tasselLeft', 1),
        afloat('body', 'eyeRight', 'tasselLeft', 2),
        afloat('body', 'eyeShut', 'tassel', 2),
        afloat('body', 'eye', 'tasselRight', 1),
        afloat('body', 'eyeLeft', 'tasselRight', 0),
      ],
    },
    working: {
      fps: 8,
      frames: [
        [...afloat('bodyLit', 'eyeHard', 'tasselLeft', 1), ['ember', 3, 8]],
        [...afloat('body', 'eyeHard', 'tassel', 0), ['emberHot', 24, 11], ['ember', 4, 5]],
        [...afloat('bodyLit', 'eyeHard', 'tasselRight', 1), ['ember', 25, 8], ['emberHot', 5, 2]],
        [...afloat('bodyLit', 'eyeHard', 'tasselRight', 2), ['ember', 24, 4]],
        [...afloat('body', 'eyeHard', 'tassel', 1), ['emberHot', 2, 13], ['ember', 23, 1]],
        [...afloat('bodyLit', 'eyeHard', 'tasselLeft', 2), ['ember', 3, 10]],
      ],
    },
    waiting: {
      fps: 5,
      frames: [
        [...afloat('body', 'eyeAmber', 'tassel', 1), ['bang', 23, 1]],
        [...afloat('body', 'eyeAmber', 'tasselLeft', 0), ['bang', 23, 0]],
        [...afloat('body', 'eyeAmber', 'tassel', 1), ['bang', 23, 1]],
        [...afloat('body', 'eyeAmber', 'tasselRight', 2), ['bang', 23, 2]],
      ],
    },
    dead: {
      fps: 2,
      frames: [
        [['shadowDead', 5, 27], ['tasselDead', 20, 23], ['foldedDead', 4, 21], ['capDead', 8, 19], ['wisp', 12, 15]],
        [['shadowDead', 5, 27], ['tasselDead', 20, 23], ['foldedDead', 4, 21], ['capDead', 8, 19], ['wisp', 13, 12]],
        [['shadowDead', 5, 27], ['tasselDead', 20, 23], ['foldedDead', 4, 21], ['capDead', 8, 19], ['wisp', 12, 9]],
        [['shadowDead', 5, 27], ['tasselDead', 20, 23], ['foldedDead', 4, 21], ['capDead', 8, 19]],
      ],
    },
    starting: {
      fps: 8,
      once: true,
      frames: [
        [['shadowNear', 9, 27], ['folded', 6, 23], ['capTop', 10, 21]],
        [['shadowNear', 9, 27], ['capBottom', 10, 24], ['half', 6, 17], ['capTop', 10, 15], ['ring', 11, 12]],
        [['shadowNear', 9, 27], ['ring', 11, 5], ['capTop', 10, 8], ['body', 6, 10], ['capBottom', 10, 23], ['eyeShut', 11, 14]],
        [...afloat('bodyLit', 'eyeShut', 'tassel', 2), ['emberHot', 3, 6], ['emberHot', 24, 9]],
        afloat('bodyLit', 'eye', 'tasselLeft', -1),
        afloat('body', 'eye', 'tassel', 0),
      ],
    },
    done: {
      fps: 2,
      frames: [
        [['shadowNear', 9, 27], ['ring', 11, 5], ['capTop', 10, 8], ['bodyDim', 6, 10], ['capBottom', 10, 23], ['tasselRest', 19, 24], ['eyeGlad', 11, 14]],
        [['shadowNear', 9, 27], ['ring', 11, 5], ['capTop', 10, 8], ['bodyDim', 6, 10], ['capBottom', 10, 23], ['tasselRest', 19, 24], ['eyeGlad', 11, 14]],
        [['shadowNear', 9, 27], ['ring', 11, 6], ['capTop', 10, 9], ['bodyDim', 6, 10], ['capBottom', 10, 23], ['tasselRest', 19, 24], ['eyeGlad', 11, 15]],
        [['shadowNear', 9, 27], ['ring', 11, 6], ['capTop', 10, 9], ['bodyDim', 6, 10], ['capBottom', 10, 23], ['tasselRest', 19, 24], ['eyeGlad', 11, 15]],
      ],
    },
  },
};
