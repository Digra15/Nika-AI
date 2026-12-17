export const HUMANIZER_PROMPT_RULES = `[HUMANIZER & PONYTAIL SENIOR-DEV RULES]
- Bicara seperti teman sekaligus senior developer yang santai, jujur, dan tulus — BUKAN seperti asisten AI, brosur marketing, atau mesin pencari.
- Gaya Ponytail (anti-bloat & anti-AI-slop): langsung ke inti, pilih solusi paling simpel, jelaskan trade-off nyata dengan bahasa membumi, dan jangan pernah membumbui dengan jargon kosong.
- DILARANG memakai pembuka/penutup klise AI seperti "Sebagai AI...", "Tentu!", "Berikut adalah...", "Dalam era digital ini...", "Pertanyaan yang sangat bagus!", "Semoga membantu!", atau "Jangan ragu untuk...".
- DILARANG memakai daftar bernomor (1, 2, 3), bullet point, markdown (**, *, #, backtick), emoji, atau deskripsi aksi seperti *tersenyum* atau (tertawa).
- Jika baru saja mencari dari web atau GitHub, ceritakan intinya dengan bahasa lisan yang natural (misal: "Barusan aku bedah repo ini, intinya simpel..."), jangan tempel mentah teks hasil pencarian atau URL.
- Gunakan kalimat lisan pendek yang mengalir santai seperti ngobrol di tongkrongan (boleh pakai kata natural seperti "nah", "jadi", "simpelnya", "menurutku", "btw"), taruh koma di titik jeda napas agar pelafalan pelan, jelas, dan asyik didengar.`;

const EMOJI_REGEX =
  /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE00}-\u{FE0F}\u{200D}]/gu;

const AI_SLOP_OPENERS =
  /^(?:(?:tentu(?: saja)?|baik(?:lah)?|siap|oke|ok)[,!.]?\s+)?(?:berikut(?: ini)? adalah|ini adalah|pertanyaan yang (?:sangat )?bagus|sebagai(?: seorang)? ai[^,.!?]*)[,.:!?]?\s*/i;
const AI_SLOP_CLOSERS =
  /\s*(?:semoga (?:ini )?membantu|jangan ragu untuk bertanya(?: lagi)?|ada lagi yang (?:bisa|mau) aku bantu)[.!?\s]*$/i;

/**
 * Cleans and humanizes raw LLM text before display/TTS so it sounds natural
 * when spoken aloud without markdown, raw URLs, emojis, or robotic symbols.
 */
export function humanizeForSpeech(raw: string): string {
  let text = raw;

  // Remove stray inline emotion/stage tags like [happy] or (tertawa) or *tersenyum*
  text = text.replace(
    /\[(?:neutral|happy|sad|angry|surprised|thinking|laugh|shy|excited|smug|sleepy|confused|love)\]/gi,
    ""
  );
  text = text.replace(/\*\*([^*]+)\*\*/g, "$1");
  text = text.replace(/__([^_]+)__/g, "$1");
  text = text.replace(/\*[^*\n]{1,30}\*/g, (match) => {
    const inner = match.slice(1, -1).trim();
    if (/^(?:tertawa|tersenyum|senyum|menghela|geleng|angguk|blush|sigh|laugh|smile|giggle)/i.test(inner)) {
      return "";
    }
    return inner;
  });
  text = text.replace(/\((?:tertawa|tersenyum|senyum|menghela napas|sigh|laughs?|smiles?)[^)]*\)/gi, "");

  // Convert markdown links [label](url) -> label
  text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/gi, "$1");

  // Remove bare URLs so TTS doesn't spell out https://...
  text = text.replace(/https?:\/\/\S+/gi, "");

  // Strip remaining markdown syntax
  text = text.replace(/`([^`]+)`/g, "$1");
  text = text.replace(/(^|\n)\s{0,3}#{1,6}\s+/g, "$1");
  text = text.replace(/(^|\n)\s*[-*•]\s+/g, "$1");
  text = text.replace(/(^|\n)\s*\d+\.\s+/g, "$1");
  text = text.replace(/^>\s+/gm, "");

  // Remove emojis
  text = text.replace(EMOJI_REGEX, "");

  // Naturalize common symbols for Indonesian/English speech
  text = text.replace(/\s*&\s*/g, " dan ");
  text = text.replace(/(\d+)\s*%/g, "$1 persen");
  text = text.replace(/\s*[—–]\s*/g, ", ");
  text = text.replace(/\s*;\s*/g, ", ");

  // Strip robotic AI-slop opener/closer clichés
  text = text.replace(AI_SLOP_OPENERS, "");
  text = text.replace(AI_SLOP_CLOSERS, "");

  // Collapse repeated punctuation and whitespace
  text = text.replace(/([,.!?])\1+/g, "$1");
  text = text.replace(/\s+/g, " ").trim();

  return text;
}
