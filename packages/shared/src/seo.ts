// What search engines and the browser tab are told about each page. The server
// writes it into the HTML head (nginx SSI, see apps/web/index.html) and the web
// app sets the same title once the page runs, so the two never disagree.

export const SITE_URL = "https://reginfo.lt";
export const SITE_NAME = "Reginfo.lt";
export const SITE_DESCRIPTION =
  "Reginfo.lt: aiški žemės sklypo ir pastatų informacija iš viešų Lietuvos registrų.";

export interface PageMeta {
  title: string;
  description: string;
  indexable: boolean;
}

// One entry per route in apps/web/src/App.tsx except /parcel/:id. nginx.conf
// lists the same paths: any other address answers 404.
export const STATIC_PAGES: Readonly<Record<string, PageMeta>> = {
  "/": {
    title: "Reginfo.lt: sklypo ir pastatų informacija",
    description:
      "Sužinokite viską apie žemės sklypą: ribos, plotas, paskirtis, pastatai, vertė ir galimi apribojimai iš viešų Lietuvos registrų.",
    indexable: true,
  },
  "/zemelapis": {
    title: "Sklypų žemėlapis – Reginfo.lt",
    description:
      "Naršykite Lietuvos žemėlapį ir spustelėkite bet kurį žemės sklypą: atsivers jo ribos, plotas, paskirtis, pastatai ir apribojimai.",
    indexable: true,
  },
  "/vieta": {
    title: "Sklypas pagal vietą – Reginfo.lt",
    description: SITE_DESCRIPTION,
    indexable: false,
  },
  "/duomenu-saltiniai": {
    title: "Duomenų šaltiniai – Reginfo.lt",
    description:
      "Iš kurių viešų Lietuvos registrų Reginfo.lt surenka sklypo ataskaitą: kadastras, adresai, pastatai, apribojimai, paveldas ir kiti.",
    indexable: true,
  },
  "/apie": {
    title: "Apie projektą – Reginfo.lt",
    description: "Kas yra Reginfo.lt, kam jis skirtas ir kaip renkami sklypų duomenys iš viešų Lietuvos registrų.",
    indexable: true,
  },
  "/naudojimosi-taisykles": {
    title: "Naudojimosi taisyklės – Reginfo.lt",
    description: "Reginfo.lt naudojimosi taisyklės: kaip galima naudoti sklypų ataskaitas ir kur pasitikrinti oficialius duomenis.",
    indexable: true,
  },
};

export const NOT_FOUND_PAGE: PageMeta = {
  title: "Puslapis nerastas – Reginfo.lt",
  description: SITE_DESCRIPTION,
  indexable: false,
};

// "/apie/" and "/apie" are one page.
export function normalizePagePath(path: string): string {
  return path.replace(/\/+$/, "") || "/";
}

export function staticPageMeta(path: string): PageMeta | undefined {
  return STATIC_PAGES[normalizePagePath(path)];
}

export const PARCEL_PATH_PREFIX = "/parcel/";

export function parcelPath(cadastralRegNo: string): string {
  return `${PARCEL_PATH_PREFIX}${encodeURIComponent(cadastralRegNo)}`;
}

export interface ParcelIdentity {
  cadastralRegNo: string;
  address?: string;
  hasStreetAddress?: boolean;
  locality?: string;
}

// A report without the flag (an older one) still has its address shown.
export function hasStreetAddress(parcel: ParcelIdentity): boolean {
  return parcel.hasStreetAddress !== false && (parcel.address ?? "").trim() !== "";
}

// "Tilto g. 2A, Vilniaus m." out of a full address, for one-line lists. BIIP
// writes from the municipality down ("Vilniaus m. sav., Senamiesčio sen.,
// Vilniaus m., Tilto g. 2A"), OpenStreetMap from the house number up ("2A,
// Tilto g., Vilnius, …, Lietuva"); both drop to street and place.
export function shortAddress(address: string): string {
  const parts = address.split(",").map((part) => part.trim());
  const biipOrder = /\bsav\.$/.test(parts[0] ?? "");
  const kept = parts.filter(
    (part) => part !== "" && part !== "Lietuva" && !/^\d{5}$/.test(part) && !/(sav\.|savivaldybė|sen\.|seniūnija|apskritis)$/.test(part),
  );
  if (biipOrder) kept.reverse();
  else if (kept.length > 1 && /^\d+\w*$/.test(kept[0]!)) kept.splice(0, 2, `${kept[1]} ${kept[0]}`);
  return kept.slice(0, 2).join(", ") || address;
}

// Where the parcel is in a few words: its street address, else the locality
// it lies in, else nothing.
export function parcelPlace(parcel: ParcelIdentity): string | undefined {
  if (hasStreetAddress(parcel)) return shortAddress(parcel.address!);
  return parcel.locality?.trim() || undefined;
}

// "Sklypas Tilto g. 2A, Vilniaus m., kad. Nr. 0101/0041:0102 – Reginfo.lt"
export function parcelPageTitle(parcel: ParcelIdentity): string {
  const place = parcelPlace(parcel);
  const subject = place ? `Sklypas ${place}, kad. Nr. ${parcel.cadastralRegNo}` : `Sklypas ${parcel.cadastralRegNo}`;
  return `${subject} – ${SITE_NAME}`;
}
