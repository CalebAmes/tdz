// NEJI (ネジ) — stands in for codex sessions: a box-headed machine balancing on one wheel, a
// single lamp on its aerial. Told apart by the square screen of a head on a thin neck; its
// signature motion is the eye sweeping across the screen while the wheel keeps it upright.
//
// Built from cels (see types.ts). Edit a grid, then: npm run sprites
import { INKS } from './palette.ts';
import type { Layer, SpriteSource } from './types.ts';

/** The machine upright: which screen, which wheel, how far the head leans (dx) and dips (dy), aerial lamp. */
const upright = (screen: string, wheel: string, dx = 0, dy = 0, lamp = 'lampOff'): Layer[] => [
  ['shadow', 9, 27],
  [wheel, 10, 21],
  ['body', 7, 16],
  ['neck', 12 + dx, 14 + dy],
  ['head', 5 + dx, 5 + dy],
  [screen, 8 + dx, 8 + dy],
  [lamp, 19 + dx, 2 + dy],
];

export const neji: SpriteSource = {
  name: 'neji',
  size: 28,
  palette: {
    ...INKS,
    b: '#8aa6ad', // steel
    B: '#c4d6d8', // steel, highlight
    n: '#4f6469', // steel, shadow
    j: '#6fd08f', // the tick on its screen when a job ended well
  },
  cels: {
    head: [
      '.kkkkkkkkkkkkkkkk.',
      'kBBbbbbbbbbbbbbbnk',
      'kBkkkkkkkkkkkkkknk',
      'kbkffffffffffffknk',
      'kbkffffffffffffknk',
      'kbkffffffffffffknk',
      'kbkffffffffffffknk',
      'kbkkkkkkkkkkkkkknk',
      'kbbbbbbbbbbbbbnnnk',
      '.kkkkkkkkkkkkkkkk.',
    ],
    neck: ['kbnk', 'kbnk'],
    body: [
      '..kkkkkkkkkk..',
      '.kBbbbbbbbbnk.',
      'kkbbHHbbbbnnkk',
      'kbkbHHbbbbnknk',
      'kkkbbbbbbnnkkk',
      '..kkkkkkkkkk..',
    ],
    // the wheel, its spokes a quarter turn apart
    wheelA: ['.kbbbbk.', 'kbnkknbk', 'bnkBBknb', 'bnkBBknb', 'kbnkknbk', '.kbbbbk.'],
    wheelB: ['.kbbbbk.', 'kbknnkbk', 'bnnBBnnb', 'bnnBBnnb', 'kbknnkbk', '.kbbbbk.'],
    shadow: ['SssssssS..'],
    lampOff: ['.k.', 'kRk', '.n.', '.n.'],
    lampOn: ['.r.', 'rLr', '.n.', '.n.'],
    lampAmber: ['.a.', 'aAa', '.n.', '.n.'],
    // screens (12 x 4): the eye at rest and sweeping
    eyeL: ['............', '.cc.........', '.cc.........', '............'],
    eyeC: ['............', '.....cc.....', '.....cc.....', '............'],
    eyeR: ['............', '.........cc.', '.........cc.', '............'],
    eyeShut: ['............', '............', '....cccc....', '............'],
    // working: lines of code running up the screen
    code1: ['gg.ggg..g...', '..GG.GGG....', 'ggg..gg.gg..', '.........c..'],
    code2: ['..GG.GGG....', 'ggg..gg.gg..', '.GGG.G......', '....c.......'],
    code3: ['ggg..gg.gg..', '.GGG.G......', 'gg.gggg..g..', '.......c....'],
    spark: ['c'],
    // waiting
    ask: ['............', '.aa......aa.', '.aa......aa.', '............'],
    askWide: ['.aa......aa.', '.aA......aA.', '.aa......aa.', '............'],
    bang: ['kkkk', 'kaAk', 'kaAk', 'kaak', 'kaak', 'kkkk', 'kaak', 'kkkk'],
    // starting: the screen warms up
    boot1: ['............', '............', '.....cc.....', '............'],
    boot2: ['............', '..cccccccc..', '............', '............'],
    boot3: ['cccccccccccc', 'cccccccccccc', 'cccccccccccc', 'cccccccccccc'],
    boot4: ['............', '.GGGGGGGGGG.', '.gggg.......', '............'],
    boot5: ['............', '.GGGGGGGGGG.', '.gggggggggg.', '............'],
    // done: a tick, and the stand folded down
    tick: ['.........jj.', '..j.....jj..', '..jj...jj...', '...jjjjj....'],
    tickDim: ['............', '..j.....jj..', '..jj...jj...', '...jjjjj....'],
    stand: ['k..', 'kk.', '.kk'],
    // dead: the head has dropped onto the body, the wheel lies flat
    headDead: [
      '.kkkkkkkkkkkkkkkk.',
      'kDDDDDDDDDDDDDDdk.',
      'kDkkkkkkkkkkkkkkek',
      'kdkffffffffffffkek',
      'kdkfrfrffffrfrfkek',
      'kdkffrffffffrffkek',
      'kdkfrfrffffrfrfkek',
      'kdkkkkkkkkkkkkkkek',
      'kDDDDDDDDDDDDDdddk',
      '.kkkkkkkkkkkkkkkk.',
    ],
    noise: ['R..R.R..R.R.'],
    bodyDead: ['..kkkkkkkkkk..', '.kDDDddddddek.', 'kkddeeddddeekk', 'kkkkkkkkkkkkkk'],
    wheelDead: ['.kkkkkkkk.', 'kDddeeddDk', '.kkkkkkkk.'],
    aerialDead: ['..dR', '.d..', 'd...', 'd...'],
    shadowDead: ['zzzzzzzzzzzzzzzzzz'],
    wisp: ['D'],
  },
  animations: {
    idle: {
      fps: 4,
      frames: [
        upright('eyeL', 'wheelA', 0, 0, 'lampOn'),
        upright('eyeC', 'wheelA', 0, 0),
        upright('eyeR', 'wheelB', 1, 0),
        upright('eyeR', 'wheelB', 1, 0, 'lampOn'),
        upright('eyeShut', 'wheelA', 0, 0),
        upright('eyeC', 'wheelA', -1, 0),
      ],
    },
    working: {
      fps: 8,
      frames: [
        upright('code1', 'wheelA', 0, 0, 'lampOn'),
        [...upright('code2', 'wheelB', 0, 1, 'lampOn'), ['spark', 24, 3]],
        upright('code3', 'wheelA', 0, 0),
        [...upright('code1', 'wheelB', 0, 1), ['spark', 2, 9]],
        upright('code2', 'wheelA', 0, 0, 'lampOn'),
        [...upright('code3', 'wheelB', 0, 1, 'lampOn'), ['spark', 25, 12]],
      ],
    },
    waiting: {
      fps: 5,
      frames: [
        [...upright('ask', 'wheelA', 0, 0, 'lampAmber'), ['bang', 1, 1]],
        [...upright('askWide', 'wheelA', 0, -1, 'lampOff'), ['bang', 1, 0]],
        [...upright('ask', 'wheelA', 0, 0, 'lampAmber'), ['bang', 1, 1]],
        [...upright('ask', 'wheelB', 0, 0, 'lampOff'), ['bang', 1, 2]],
      ],
    },
    dead: {
      fps: 2,
      frames: [
        [['shadowDead', 5, 27], ['wheelDead', 17, 24], ['bodyDead', 3, 23], ['headDead', 3, 14], ['aerialDead', 17, 11], ['wisp', 10, 10]],
        [['shadowDead', 5, 27], ['wheelDead', 17, 24], ['bodyDead', 3, 23], ['headDead', 3, 14], ['aerialDead', 17, 11], ['noise', 6, 17], ['wisp', 11, 7]],
        [['shadowDead', 5, 27], ['wheelDead', 17, 24], ['bodyDead', 3, 23], ['headDead', 3, 14], ['aerialDead', 17, 11], ['wisp', 10, 4]],
        [['shadowDead', 5, 27], ['wheelDead', 17, 24], ['bodyDead', 3, 23], ['headDead', 3, 14], ['aerialDead', 17, 11], ['noise', 6, 20]],
      ],
    },
    starting: {
      fps: 8,
      once: true,
      frames: [
        upright('boot1', 'wheelA', 0, 2),
        upright('boot2', 'wheelA', 0, 2),
        upright('boot3', 'wheelB', 0, 1, 'lampOn'),
        upright('boot4', 'wheelB', 0, 0),
        upright('boot5', 'wheelA', 0, -1, 'lampOn'),
        upright('eyeC', 'wheelA', 0, 0, 'lampOn'),
      ],
    },
    done: {
      fps: 2,
      frames: [
        [...upright('tick', 'wheelA', 0, 1, 'lampOn'), ['stand', 18, 24]],
        [...upright('tick', 'wheelA', 0, 1, 'lampOn'), ['stand', 18, 24]],
        [...upright('tickDim', 'wheelA', 0, 2, 'lampOn'), ['stand', 18, 24]],
        [...upright('tick', 'wheelA', 0, 2, 'lampOn'), ['stand', 18, 24]],
      ],
    },
  },
};
