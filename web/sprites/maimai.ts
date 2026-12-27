// MAIMAI (マイマイ) — stands in for plain shell sessions: a snail, because it carries its shell
// with it. Told apart by the low spiral dome and the two eyes on stalks; its signature motion
// is the stalks feeling the air, one after the other.
//
// Built from cels (see types.ts). Edit a grid, then: npm run sprites
import { INKS } from './palette.ts';
import type { Layer, SpriteSource } from './types.ts';

/** The snail out of its shell: the two stalks (near, far), and how far the shell has lifted. */
const out = (near: string, far: string, lift = 0, foot = 'foot'): Layer[] => [
  ['shadow', 3, 27],
  [foot, 2, 22],
  ['neck', 18, 15],
  [far, 19, 10],
  [near, 22, 10],
  ['shell', 3, 11 - lift],
];

export const maimai: SpriteSource = {
  name: 'maimai',
  size: 28,
  palette: {
    ...INKS,
    p: '#d98c98', // body (dusty rose)
    P: '#f2b8c0', // body, highlight
    q: '#9a5560', // body, shadow
  },
  cels: {
    shell: [
      '....kkkkkk....',
      '..kkmmmmmmkk..',
      '.kmmmHHHHmmmk.',
      'kmmmHmmmmHmmMk',
      'kmmHmmHHmmHmMk',
      'kmmHmHmmHmHmMk',
      'kmmHmHHmmmHmMk',
      'kmmmHmmmmHmMMk',
      'kmmmmHHHHmmMMk',
      '.kmmmmmmmmMMk.',
      '..kkkkkkkkkk..',
    ],
    foot: ['..kkkkkkkkkkkkkkkkkkk.', '.kPPpppppppppppppppppk', 'kqpppppppppppppppppqk.', '.kkkkkkkkkkkkkkkkkkk..'],
    // crawling: the foot drawn out long, then gathered up
    footLong: ['...kkkkkkkkkkkkkkkkkkkk.', '.kkPPppppppppppppppppppk', 'kqppppppppppppppppppppqk', '.kkkkkkkkkkkkkkkkkkkkkk.'],
    neck: ['..kkkk.', '.kpPppk', '.kppppk', 'kpPpppk', 'kppppqk', 'kpppqk.', 'kpppqk.', 'kpppqk.'],
    neckLow: ['..kkkk.', '.kpPppk', 'kpPpppk', 'kppppqk'],
    // an eye on its stalk: upright, leaning back, leaning forward
    stalk: ['cc', 'cc', '.p', '.p', '.p'],
    stalkBack: ['cc.', 'cc.', '.p.', '..p', '..p'],
    stalkFwd: ['.cc', '.cc', '.p.', 'p..', 'p..'],
    stalkBlink: ['..', 'pp', '.p', '.p', '.p'],
    stalkAmber: ['aa', 'aA', '.p', '.p', '.p'],
    stalkShort: ['cc', 'cc', '.p'],
    stalkAsleep: ['pp', '.p'],
    shadow: ['.SssssssssssssssssssS.'],
    trail: ['g.g..G...G'],
    trailShort: ['g..G'],
    bang: ['kkkk', 'kaAk', 'kaAk', 'kaak', 'kaak', 'kkkk', 'kaak', 'kkkk'],
    zed: ['mmmm', '..m.', '.m..', 'mmmm'],
    zedSmall: ['MMM', '.M.', 'MMM'],
    // dead: nobody home
    shellDead: [
      '....kkkkkk....',
      '..kkDDDDDDkk..',
      '.kDDDeeeeDDDk.',
      'kDDDeDDDDeDDdk',
      'kDDeDDeeDDeDdk',
      'kDDeDerDeDeDdk',
      'kDDeDeeDDDeDdk',
      'kDDDeDDDDeDddk',
      'kDDDDeeeeDDddk',
      '.kDDDDDDDDddk.',
      '..kkkkkkkkkk..',
    ],
    shadowDead: ['zzzzzzzzzzzzzzzz'],
    wisp: ['D'],
  },
  animations: {
    idle: {
      fps: 4,
      frames: [
        out('stalk', 'stalk'),
        out('stalkFwd', 'stalk'),
        out('stalkFwd', 'stalkBack'),
        out('stalk', 'stalkBack'),
        out('stalkBlink', 'stalkBlink'),
        out('stalkBack', 'stalk'),
      ],
    },
    working: {
      fps: 8,
      frames: [
        [...out('stalkFwd', 'stalkFwd', 0, 'footLong'), ['trail', 0, 20]],
        [...out('stalkFwd', 'stalk', 1, 'footLong'), ['trailShort', 0, 20]],
        [...out('stalk', 'stalkFwd', 1)],
        [...out('stalkFwd', 'stalkFwd', 0), ['trailShort', 0, 20]],
        [...out('stalkFwd', 'stalk', 0, 'footLong'), ['trail', 0, 20]],
        [...out('stalk', 'stalkFwd', 1)],
      ],
    },
    waiting: {
      fps: 5,
      frames: [
        [...out('stalkAmber', 'stalkAmber'), ['bang', 9, 1]],
        [...out('stalkAmber', 'stalkAmber', 1), ['bang', 9, 0]],
        [...out('stalkAmber', 'stalkAmber'), ['bang', 9, 1]],
        [...out('stalkAmber', 'stalkAmber'), ['bang', 9, 2]],
      ],
    },
    dead: {
      fps: 2,
      frames: [
        [['shadowDead', 6, 27], ['shellDead', 7, 15], ['wisp', 13, 11]],
        [['shadowDead', 6, 27], ['shellDead', 7, 15], ['wisp', 14, 8]],
        [['shadowDead', 6, 27], ['shellDead', 7, 15], ['wisp', 13, 5]],
        [['shadowDead', 6, 27], ['shellDead', 7, 15]],
      ],
    },
    starting: {
      fps: 8,
      once: true,
      frames: [
        [['shadow', 3, 27], ['shell', 3, 15]],
        [['shadow', 3, 27], ['shell', 4, 15]],
        [['shadow', 3, 27], ['foot', 2, 22], ['neckLow', 18, 19], ['shell', 3, 12]],
        [['shadow', 3, 27], ['foot', 2, 22], ['neck', 18, 15], ['shell', 3, 11]],
        [['shadow', 3, 27], ['foot', 2, 22], ['neck', 18, 15], ['stalkShort', 19, 12], ['stalkShort', 22, 12], ['shell', 3, 10]],
        out('stalk', 'stalk'),
      ],
    },
    done: {
      fps: 2,
      frames: [
        [['shadow', 3, 27], ['foot', 2, 22], ['neckLow', 18, 19], ['stalkAsleep', 19, 17], ['stalkAsleep', 22, 17], ['shell', 3, 12], ['zedSmall', 21, 12]],
        [['shadow', 3, 27], ['foot', 2, 22], ['neckLow', 18, 19], ['stalkAsleep', 19, 17], ['stalkAsleep', 22, 17], ['shell', 3, 12], ['zedSmall', 22, 11], ['zed', 23, 5]],
        [['shadow', 3, 27], ['foot', 2, 22], ['neckLow', 18, 19], ['stalkAsleep', 19, 17], ['stalkAsleep', 22, 17], ['shell', 3, 11], ['zed', 24, 4]],
        [['shadow', 3, 27], ['foot', 2, 22], ['neckLow', 18, 19], ['stalkAsleep', 19, 17], ['stalkAsleep', 22, 17], ['shell', 3, 11]],
      ],
    },
  },
};
