export const POPULAR_COLLECTIONS = [
  { slug: 'plushpepe', name: 'Plush Pepe' },
  { slug: 'durovscap', name: "Durov's Cap" },
  { slug: 'preciouspeach', name: 'Precious Peach' },
  { slug: 'scaredcat', name: 'Scared Cat' },
  { slug: 'astralshard', name: 'Astral Shard' },
  { slug: 'lootbag', name: 'Loot Bag' },
  { slug: 'perfumebottle', name: 'Perfume Bottle' },
  { slug: 'swisswatch', name: 'Swiss Watch' },
  { slug: 'genielamp', name: 'Genie Lamp' },
  { slug: 'vintagecigar', name: 'Vintage Cigar' },
  { slug: 'toybear', name: 'Toy Bear' },
  { slug: 'signetring', name: 'Signet Ring' },
  { slug: 'khabibspapakha', name: "Khabib's Papakha" },
  { slug: 'jellybunny', name: 'Jelly Bunny' },
  { slug: 'witchhat', name: 'Witch Hat' },
  { slug: 'snoopdogg', name: 'Snoop Dogg' },
  { slug: 'bdaycandle', name: 'Birthday Candle' },
  { slug: 'santahat', name: 'Santa Hat' },
  { slug: 'lolpop', name: 'Lol Pop' },
  { slug: 'chillflame', name: 'Chill Flame' },
  { slug: 'starnotepad', name: 'Star Notepad' },
  { slug: 'prettyposy', name: 'Pretty Posy' },
  { slug: 'victorymedal', name: 'Victory Medal' },
  { slug: 'snowglobe', name: 'Snow Globe' },
  { slug: 'winterwreath', name: 'Winter Wreath' },
  { slug: 'moussecake', name: 'Mousse Cake' },
  { slug: 'springbasket', name: 'Spring Basket' },
  { slug: 'swagbag', name: 'Swag Bag' },
  { slug: 'partysparkler', name: 'Party Sparkler' },
  { slug: 'jollychimp', name: 'Jolly Chimp' },
] as const;

const collectionNames = new Map<string, string>(POPULAR_COLLECTIONS.map(({ slug, name }): [string, string] => [slug, name]));

export function collectionNameForSlug(slug: string): string | undefined {
  return collectionNames.get(slug.toLowerCase());
}
