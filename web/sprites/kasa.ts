// KASA (笠) — stands in for claude sessions: a wanderer under a wide paper hat, cloak to the
// ankles, an orange scarf that never hangs still. Told apart by the cone of the hat and the
// scarf tail; its signature motion is the scarf in the wind.
//
// Built from cels (see types.ts): the cloak is drawn once, and only the scarf, the eyes and
// whatever the hands hold are redrawn from frame to frame. Edit a grid, then: npm run sprites
import { INKS } from './palette.ts';
import type { Layer, SpriteSource } from './types.ts';

/** The standing figure without its scarf tail; dy lowers hat and face (a breath, a nod). */
const stand = (face: string, dy = 0): Layer[] => [
  ['shadow', 8, 27],
  ['cloak', 6, 15],
  ['feet', 8, 24],
  [face, 9, 12 + dy],
  ['hat', 4, 5 + dy],
];

export const kasa: SpriteSource = {
  name: 'kasa',
  size: 28,
  palette: {
    ...INKS,
    v: '#ff8552', // scarf (the claude orange)
    V: '#ffb48f', // scarf, highlight
    x: '#b84a2a', // scarf, shadow
    u: '#ac2a27', // cloak (between the red and its shadow, so the scarf stands out on it)
  },
  cels: {
    hat: [
      '.........kk.........',
      '.......kkwmkk.......',
      '.....kkwmmmmMkk.....',
      '...kkwmmmmmmmmMkk...',
      '.kkwmmmmmmmmmmmmMkk.',
      'kLHHHHHHHHHHHHHHHHhk',
      '.kkkkkkkkkkkkkkkkkk.',
    ],
    face: ['kffffffffk', 'kfccffccfk', 'kffffffffk'],
    faceBlink: ['kffffffffk', 'kffffffffk', 'kfccffccfk'],
    faceDown: ['kffffffffk', 'kffffffffk', 'kccffffcck'],
    faceAmber: ['kfaaffaafk', 'kfaAffaAfk', 'kffffffffk'],
    cloak: [
      '..kVvvvvvvvvxk..',
      '..kkxvvvvvvxkk..',
      '.kuukkkkkkkkhhk.',
      '.kuHuuuuuuuuhhk.',
      'kuHHuuuuuuuuuhhk',
      'kuHuuuuuuuuuuhhk',
      'kuHuuuuuuuuuuhhk',
      'kuuuuuuuuuuuuhhk',
      '.kkkkkkkkkkkkkk.',
    ],
    feet: ['kMmk....kMmk', 'kkkk....kkkk'],
    shadow: ['SssssssssssS'],
    // the scarf tail, streaming to the right: level, lifted, dropped
    tail1: ['.kkkk..', 'kvvVvkk', '.kkvvvk', '...kkk.'],
    tail2: ['...kkk.', '.kkvVvk', 'kvvvkk.', '.kkk...'],
    tail3: ['.kk....', 'kvvkk..', '.kvVvkk', '..kkvvk', '....kk.'],
    tailRest: ['.kkkkk.', 'kvVvvxk', '.kkkkk.'],
    // working: a paper slip held out, lines of writing appearing on it, and the brush
    slip0: ['kkkkkk', 'kmmmmk', 'kmmmmk', 'kmmmmk', 'kmmmmk', 'kmmmmk', 'kMMMMk', 'kkkkkk'],
    slip1: ['kkkkkk', 'kmmmmk', 'kmGGmk', 'kmmmmk', 'kmmmmk', 'kmmmmk', 'kMMMMk', 'kkkkkk'],
    slip2: ['kkkkkk', 'kmmmmk', 'kmGGmk', 'kmGmmk', 'kmmmmk', 'kmmmmk', 'kMMMMk', 'kkkkkk'],
    slip3: ['kkkkkk', 'kmmmmk', 'kmGGmk', 'kmGmmk', 'kmGGmk', 'kmmmmk', 'kMMMMk', 'kkkkkk'],
    brush: ['..k', '.kM', 'kHk', 'kk.'],
    ink: ['g'],
    // waiting: the mark every character raises when it needs you
    bang: ['kkkk', 'kaAk', 'kaAk', 'kaak', 'kaak', 'kkkk', 'kaak', 'kkkk'],
    // starting: the hat comes down on its own
    streaks: ['..m....M..', '..m....M..', '.......M..', '..m.......'],
    cloakLow: [
      '..kVvvvvvvvvxk..',
      '..kkxvvvvvvxkk..',
      '.kuukkkkkkkkhhk.',
      'kuHHuuuuuuuuuhhk',
      'kuHuuuuuuuuuuhhk',
      '.kkkkkkkkkkkkkk.',
    ],
    // done: sitting under the hat with a cup of tea
    sit: [
      '...kVvvvvvvvxk...',
      '...kkxvvvvvxkk...',
      '..kuukkkkkkkhhk..',
      '.kuHuuuuuuuuuhhk.',
      'kuHHuuuuuuuuuuhhk',
      'kuuuuuuuuuuuuuhhk',
      '.kkkkkkkkkkkkkkk.',
    ],
    cup: ['kmmmk', 'kMMMk', '.kkk.'],
    steam1: ['.m.', 'm..', '.m.'],
    steam2: ['m..', '.m.', 'm..'],
    // dead: only the hat is left, lying where it fell
    hatDead: [
      '.........kk.........',
      '.......kkDDkk.......',
      '.....kkDDDDDdkk.....',
      '...kkDDDDDDDDDdkk...',
      '.kkDDDDDDDDDDDDDdkk.',
      'kDddddddddddddddddek',
      '.kkkkkkkkkkkkkkkkkk.',
    ],
    scarfDead: ['.kkkkkkkkk.', 'kxxxxxxxxxk', '.kkkkkkkkk.'],
    shadowDead: ['zzzzzzzzzzzzzzzzzz'],
    wisp: ['D'],
  },
  animations: {
    idle: {
      fps: 4,
      frames: [
        [...stand('face'), ['tail1', 19, 15]],
        [...stand('face'), ['tail2', 19, 14]],
        [...stand('face', 1), ['tail1', 19, 15]],
        [...stand('faceBlink', 1), ['tail3', 19, 15]],
        [...stand('face', 1), ['tail1', 19, 15]],
        [...stand('face'), ['tail2', 19, 14]],
      ],
    },
    working: {
      fps: 8,
      frames: [
        [...stand('faceDown', 1), ['tail2', 19, 14], ['slip0', 1, 14], ['brush', 5, 13]],
        [...stand('faceDown', 1), ['tail1', 19, 15], ['slip1', 1, 14], ['brush', 5, 14], ['ink', 0, 12]],
        [...stand('faceDown', 2), ['tail3', 19, 15], ['slip1', 1, 14], ['brush', 4, 15]],
        [...stand('faceDown', 1), ['tail1', 19, 15], ['slip2', 1, 14], ['brush', 5, 15], ['ink', 7, 11]],
        [...stand('faceDown', 1), ['tail2', 19, 14], ['slip2', 1, 14], ['brush', 4, 16]],
        [...stand('faceDown', 2), ['tail3', 19, 15], ['slip3', 1, 14], ['brush', 5, 17], ['ink', 0, 20]],
      ],
    },
    waiting: {
      fps: 5,
      frames: [
        [...stand('faceAmber'), ['tail1', 19, 15], ['bang', 22, 1]],
        [...stand('faceAmber'), ['tail2', 19, 14], ['bang', 22, 0]],
        [...stand('faceAmber'), ['tail1', 19, 15], ['bang', 22, 1]],
        [...stand('faceAmber'), ['tail3', 19, 15], ['bang', 22, 2]],
      ],
    },
    dead: {
      fps: 2,
      frames: [
        [['shadowDead', 5, 27], ['scarfDead', 16, 24], ['hatDead', 3, 20], ['wisp', 13, 16]],
        [['shadowDead', 5, 27], ['scarfDead', 16, 24], ['hatDead', 3, 20], ['wisp', 14, 13]],
        [['shadowDead', 5, 27], ['scarfDead', 16, 24], ['hatDead', 3, 20], ['wisp', 13, 10]],
        [['shadowDead', 5, 27], ['scarfDead', 16, 24], ['hatDead', 3, 20]],
      ],
    },
    starting: {
      fps: 8,
      once: true,
      frames: [
        [['streaks', 9, 0], ['hat', 4, 1]],
        [['shadow', 8, 27], ['streaks', 9, 3], ['hat', 4, 8]],
        [['shadow', 8, 27], ['cloakLow', 6, 19], ['hat', 4, 13], ['tail3', 19, 19]],
        [['shadow', 8, 27], ['cloak', 6, 16], ['feet', 8, 24], ['face', 9, 13], ['hat', 4, 7], ['tail2', 19, 15]],
        [...stand('face', -1), ['tail2', 19, 13]],
        [...stand('face'), ['tail1', 19, 15]],
      ],
    },
    done: {
      fps: 2,
      frames: [
        [['shadow', 8, 27], ['sit', 6, 19], ['tailRest', 21, 23], ['hat', 5, 13], ['cup', 1, 23], ['steam1', 2, 19]],
        [['shadow', 8, 27], ['sit', 6, 19], ['tailRest', 21, 23], ['hat', 5, 13], ['cup', 1, 23], ['steam2', 2, 18]],
        [['shadow', 8, 27], ['sit', 6, 19], ['tailRest', 21, 23], ['hat', 5, 14], ['cup', 1, 23], ['steam1', 2, 18]],
        [['shadow', 8, 27], ['sit', 6, 19], ['tailRest', 21, 23], ['hat', 5, 14], ['cup', 1, 23], ['steam2', 2, 19]],
      ],
    },
  },
};
