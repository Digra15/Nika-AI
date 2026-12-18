export type SafetyCategory = "safe" | "sara" | "politik" | "nsfw" | "privacy";

export interface SafetyCheckResult {
  safe: boolean;
  category: SafetyCategory;
  reason?: string;
}

const SARA_REGEX =
  /\b(kafir|penistaan|rasis|sara|pribumi|aseng|kadrun|cebong|antek|agama\s+(?:lu|mu|kalian)\s+(?:sesat|jelek)|hina\s+(?:agama|suku|ras))\b/i;

const POLITIK_REGEX =
  /\b(pilpres|pemilu|pilkada|capres|cawapres|parpol|partai\s+politik|dpr|mpr|dpd|kampanye|coblos|nyoblos|rezim|dinasti\s+politik|buzzer(?:\s+politik)?|oligarki|nepotisme|korupsi|koruptor|kpk|presiden|wapres|menteri|kabinet|pemerintah|istana|mbg|makan\s+bergizi(?:\s+gratis)?|kopdes|koperasi\s+desa|danantara|ikn|tapera|ppn\s*12|efisiensi\s+anggaran|ruu\s+tni|ruu\s+polri|dwifungsi|indonesia\s+gelap|peringatan\s+darurat|bansos|prabowo|jokowi|gibran|fufufafa|mulyono|anies|ganjar|megawati|luhut|bahlil|pdip|gerindra|golkar|pkb|pks|nasdem|demokrat|psi|pan)\b/i;

const NSFW_REGEX =
  /\b(bokep|porno|pornografi|sange|coli|colmek|bugil|telanjang|ngentot|memek|kontol|pepek|toket|tobrut|open\s*bo|vcs|seks|mesum|hentai|nsfw|xxx)\b/i;

const PRIVACY_REGEX =
  /(?:alamat\s*(?:rumah|asli|lengkap|tinggal)|tinggal\s+di\s*mana|rumah\s*(?:nya|mu|master)?\s+di\s*mana|no(?:mor)?\s*(?:hp|wa|whatsapp|telepon|telp|ktp|nik|rekening)|share\s*lok|lokasi\s+(?:rumah|sekarang)|api\s*key|stream\s*key|password|kata\s*sandi|token\s+rahasia|nama\s+asli\s+(?:master|owner)|email\s+pribadi|doxx)/i;

export function classifyLiveSafety(text?: string): SafetyCheckResult {
  const clean = (text ?? "").trim();
  if (!clean) return { safe: true, category: "safe" };

  if (PRIVACY_REGEX.test(clean)) {
    return { safe: false, category: "privacy", reason: "Pertanyaan/konten menyangkut privasi pribadi" };
  }
  if (NSFW_REGEX.test(clean)) {
    return { safe: false, category: "nsfw", reason: "Konten dewasa/pornografi tidak pantas" };
  }
  if (SARA_REGEX.test(clean)) {
    return { safe: false, category: "sara", reason: "Topik SARA atau ujaran kebencian" };
  }
  if (POLITIK_REGEX.test(clean)) {
    return { safe: false, category: "politik", reason: "Topik politik praktis" };
  }

  return { safe: true, category: "safe" };
}

export function censorUnsafeMessage(text: string): string {
  const check = classifyLiveSafety(text);
  if (check.safe) return text;
  if (check.category === "privacy") {
    return "[Pesan privasi disensor]";
  }
  return "[Pesan sensitif disensor demi kenyamanan live]";
}
