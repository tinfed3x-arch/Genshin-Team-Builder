// KeqingMains links for a character. Most have a quick guide at
// /q/<slug>-quickguide/, slugged from the full name (Aino → aino). The rest
// are listed below, checked against keqingmains.com/wp-sitemap-posts-quick-guides-1.xml
// and the infographics sitemap (wp-sitemap-posts-i-1.xml).

export type KqmLink = { label: string; href: string };

const BASE = "https://keqingmains.com";
const quick = (slug: string): KqmLink[] => [{ label: "KQM guide", href: `${BASE}/q/${slug}-quickguide/` }];
const info = (...pages: [label: string, slug: string][]): KqmLink[] =>
  pages.map(([label, slug]) => ({ label, href: `${BASE}/i/${slug}/` }));

const OVERRIDES: Record<string, KqmLink[]> = {
  // Quick guides filed under the given name only.
  "Yae Miko": quick("yae"),
  "Raiden Shogun": quick("raiden"),
  "Kamisato Ayaka": quick("ayaka"),
  "Kamisato Ayato": quick("ayato"),
  "Kaedehara Kazuha": quick("kazuha"),
  "Sangonomiya Kokomi": quick("kokomi"),
  "Arataki Itto": quick("itto"),
  "Shikanoin Heizou": quick("heizou"),
  "Kujou Sara": quick("sara"),
  "Yumemizuki Mizuki": quick("mizuki"),
  "Kuki Shinobu": quick("shinobu"),
  "Yun Jin": quick("yunjin"),
  "Traveler (Dendro)": quick("dendro-traveler"),
  "Traveler (Hydro)": quick("hydro-traveler"),
  "Traveler (Pyro)": quick("pyro-traveler"),
  // No quick guide: link the infographics instead.
  "Traveler (Anemo)": info(["KQM infographic", "anemo-traveler"]),
  "Traveler (Geo)": info(["KQM infographic", "geo-traveler"]),
  "Traveler (Electro)": info(["KQM infographic", "electro-traveler"]),
  "Traveler (Cryo)": info(["KQM: Stellar-Conduct", "cryo-traveler-stellar-conduct"], ["Stellar Swirl", "cryo-traveler-stellar-swirl"]),
  Xinyan: info(["KQM: Shielder", "xinyan-shielder"], ["Pyro", "xinyan-pyro"], ["Physical", "xinyan-physical"]),
  Mitya: info(["KQM: On-field", "mitya-on-field"], ["Off-field", "mitya-off-field"]),
  Vesna: info(["KQM infographic", "vesna"]),
  Valeriy: info(["KQM infographic", "valeriy"]),
  // Nothing on KQM.
  Manekin: [],
  Manekina: [],
};

export const kqmLinks = (name: string): KqmLink[] =>
  OVERRIDES[name] ??
  quick(
    name
      .toLowerCase()
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, ""),
  );
