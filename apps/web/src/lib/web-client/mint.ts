/**
 * Address minting. The word lists and the format match the native app in
 * `src-tauri/src/accounts.rs`: one adjective, one noun, and an integer 1..=999,
 * joined with hyphens.
 */

export const ADJECTIVES = [
  "amber", "ancient", "apricot", "arctic", "azure", "balmy", "beige", "bitter", "blazing",
  "bold", "breezy", "bright", "brisk", "bronze", "calm", "candid", "cerise", "cheerful",
  "chill", "civic", "clever", "cloudy", "cobalt", "coral", "cosmic", "cozy", "crisp",
  "crimson", "crystal", "curious", "dainty", "dapper", "daring", "dewy", "diligent",
  "dreamy", "dusty", "eager", "early", "earthy", "easy", "elegant", "ember", "emerald",
  "epic", "even", "expert", "faint", "fancy", "fearless", "fiery", "fine", "fierce",
  "fleet", "floral", "foggy", "forest", "frank", "free", "fresh", "frosty", "gentle",
  "giddy", "glacial", "gleaming", "golden", "grand", "grassy", "green", "happy", "hardy",
  "hazel", "hearty", "honest", "hopeful", "humble", "icy", "indigo", "ivory", "jade",
  "jolly", "jovial", "keen", "kind", "kindly", "lanky", "lavish", "lemon", "light",
  "lilac", "lively", "lucky", "lunar", "lush", "mellow", "merry", "mighty", "mild",
  "mint", "misty", "modest", "mossy", "neat", "nimble", "noble", "olive", "opal",
  "orange", "pastel", "peach", "pearl", "plucky", "plum", "polite", "proud", "quick",
  "quiet", "rapid", "regal", "rich", "rosy", "royal", "ruby", "rustic", "saffron",
  "sage", "sandy", "scarlet",
] as const;

export const NOUNS = [
  "acorn", "alder", "ant", "arrow", "aspen", "badger", "bay", "beacon", "bear", "beaver",
  "bee", "bell", "birch", "bird", "bison", "bloom", "boat", "bolt", "branch", "breeze",
  "brick", "brook", "brush", "buck", "bugle", "cactus", "candle", "canoe", "canyon",
  "cardinal", "cedar", "cello", "cherry", "cliff", "cloud", "clover", "coast", "comet",
  "conch", "cove", "crane", "creek", "crest", "crow", "cypress", "daisy", "dawn", "deer",
  "delta", "den", "dingo", "dock", "dove", "dragon", "drum", "dune", "eagle", "earth",
  "echo", "elk", "ember", "falcon", "fern", "ferry", "field", "fig", "finch", "fir",
  "fire", "fjord", "flint", "flower", "flute", "fog", "forest", "fox", "frost", "galaxy",
  "garden", "gate", "gecko", "gem", "glacier", "glen", "globe", "goose", "gorge", "grove",
  "gull", "harbor", "hare", "hawk", "hazel", "heron", "hill", "hollow", "hornet", "horse",
  "inlet", "iris", "island", "ivy", "jade", "jay", "juniper", "kayak", "kite", "koala",
  "lagoon", "lake", "lark", "leaf", "ledge", "lemon", "lily", "lion", "lotus", "lynx",
  "maple", "marsh", "meadow", "mesa", "mint", "mist", "moon", "moss", "moth", "mountain",
] as const;

/** A random index in `[0, length)`. `random` returns a number in `[0, 1)`. */
function pick<T>(items: readonly T[], random: () => number): T {
  const index = Math.floor(random() * items.length);
  return items[Math.min(Math.max(index, 0), items.length - 1)];
}

/** `adjective-noun-number`, with the number in 1..=999. */
export function mintLocalPart(random: () => number = Math.random): string {
  const adjective = pick(ADJECTIVES, random);
  const noun = pick(NOUNS, random);
  const number = 1 + Math.floor(random() * 999);
  return `${adjective}-${noun}-${number}`;
}

/** Title-case each hyphen-separated part: `jazz-hornet-42` -> `Jazz Hornet 42`. */
export function displayName(localPart: string): string {
  return localPart
    .split("-")
    .map((part) => {
      if (part.length === 0) return "";
      return part.charAt(0).toUpperCase() + part.slice(1).toLowerCase();
    })
    .join(" ");
}

/** The full address for a local part and the login domain. */
export function mintAddress(domain: string, random: () => number = Math.random): string {
  return `${mintLocalPart(random)}@${domain}`;
}