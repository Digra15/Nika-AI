export type LiveEventType = "gift" | "comment" | "follow" | "join" | "like";

export interface LiveEvent {
  type: LiveEventType;
  user: string;
  avatarUrl?: string;
  text?: string;
  giftName?: string;
  giftCount?: number;
  diamondCount?: number;
  likeCount?: number;
  totalLikes?: number;
  timestamp: number;
}

export interface TrendingRepo {
  fullName: string;
  description: string;
  language: string;
  stars: number;
  url: string;
}

export interface IdleHostTurn {
  kind: "repo_teardown" | "greet_viewers" | "qa_prompt" | "zythera_topic";
  prompt: string;
  repo?: TrendingRepo;
  viewers?: string[];
}

const SPAM_REGEX = /(?:slot\s*gacor|judi|maxwin|pinjol|klik\s+link\s+bio|wa\.me\/|t\.me\/(?!zythera))/i;

const ZYTHERA_TOPICS = [
  "lagi muter playlist santai biar suasana live adem",
  "cemilan paling enak buat nemenin nongkrong sore atau malem",
  "minuman favorit pas lagi santai, kopi, teh, atau es coklat",
  "film atau series yang lagi seru ditonton akhir-akhir ini",
  "game santai yang cocok dimainin pas lagi pengen rileks",
  "momen paling bikin mood naik pas hari lagi capek",
  "rencana santai buat akhir pekan nanti, di rumah aja atau keluar",
  "lagu nostalgia yang tiba-tiba kepikiran hari ini",
  "cuaca hari ini yang enaknya buat rebahan atau jalan santai",
  "kebiasaan unik pas lagi begadang atau nunggu ngantuk",
  "makanan yang paling sering bikin lapar tengah malam",
  "hal receh yang hari ini bikin senyum-senyum sendiri"
];

const QA_PROMPTS = [
  "Kalian lagi santai ngapain nih, udah ngopi atau belum?",
  "Hari ini lagi dengerin lagu apa atau main game apa?",
  "Tim rebahan atau tim masih sibuk di luar nih?",
  "Lagi pengen ngemil apa jam segini?",
  "Cuaca di tempat kalian lagi adem, hujan, atau panas?",
  "Film atau tontonan apa yang belakangan ini bikin betah nonton?",
  "Lebih suka kopi susu, teh manis, atau air putih dingin?",
  "Hari ini capek banget atau masih aman tenaganya?",
  "Kalau lagi gabut paling sering buka apa di HP?",
  "Ada lagu wajib yang selalu kalian puter pas lagi santai?",
  "Tim tidur cepet atau tim begadang nih di sini?",
  "Makanan favorit kalian pas lagi pengen yang hangat-hangat apa?",
  "Lagi pada nongkrong di kamar, di kosan, atau di jalan?",
  "Weekend nanti ada rencana jalan atau mau full istirahat?",
  "Pilih mana, makan pedes banget atau makan manis banget?",
  "Ada yang mau request obrolan ringan atau cerita random hari ini?",
  "Jangan lupa tap-tap layar biar room makin rame ya, kalian lagi santai di mana nih?",
  "Debat santai nih: bubur diaduk atau nggak diaduk? Tulis di komen!",
  "Pilih satu: Indomie kuah pake telor atau Indomie goreng double?",
  "Yang mau dicek khodam kocaknya, langsung ketik 'cek khodam' di komen ya!",
  "Berani di-roast Nika? Ketik 'roast aku' di komen sekarang!",
  "Ketik 'rating nama' kalau mau Nika kasih skor 1 sampai 10 buat nama kalian!",
  "Yang lagi baper atau pengen dipuji manis tipis, ketik 'gombalin' di komen deh!",
  "Mau denger rahasia kecil dari Nika? Ketik 'bisikin' di komen, nanti Nika bisikin!",
  "Yang baru mampir jangan malu, ketik 'sapa aku' biar langsung Nika sapa!"
];

const FALLBACK_REPOS: TrendingRepo[] = [
  {
    fullName: "obra/superpowers",
    description: "Structured skills and workflows for coding agents.",
    language: "TypeScript",
    stars: 0,
    url: "https://github.com/obra/superpowers"
  },
  {
    fullName: "n8n-io/n8n",
    description: "Fair-code workflow automation platform with native AI capabilities.",
    language: "TypeScript",
    stars: 0,
    url: "https://github.com/n8n-io/n8n"
  }
];

function computePriority(event: LiveEvent): number {
  if (event.type === "gift") return 1;
  if (event.type === "comment") {
    const t = (event.text ?? "").toLowerCase();
    if (
      t.includes("?") ||
      /\b(nika|coding|kode|ai|agent|python|js|ts|n8n|zythera|repo|github|error|bug|belajar|cara)\b/.test(t)
    ) {
      return 1;
    }
    return 3;
  }
  if (event.type === "follow") return 2;
  return 4;
}

export class ZytheraLiveHostService {
  private readonly queue: Array<LiveEvent & { priority: number }> = [];
  private readonly viewerLastSeen = new Map<string, number>();
  private readonly viewerGreetedAt = new Map<string, number>();
  private readonly viewerProfiles = new Map<
    string,
    { comments: string[]; gifts: string[]; lastSeen: number }
  >();
  private cachedRepos: TrendingRepo[] = [];
  private reposFetchedAt = 0;
  private repoCursor = 0;
  private idleStep = 0;
  private qaCursor = 0;
  private topicCursor = 0;
  private readonly usedQaIndices = new Set<number>();
  private readonly usedTopicIndices = new Set<number>();

  private readonly viewerGreetCooldownMs = 5 * 60 * 1000;
  private readonly repoCacheTtlMs = 30 * 60 * 1000;

  clearSession(): void {
    this.queue.length = 0;
    this.viewerLastSeen.clear();
    this.viewerGreetedAt.clear();
    this.viewerProfiles.clear();
    this.usedQaIndices.clear();
    this.usedTopicIndices.clear();
    this.idleStep = 0;
  }

  getViewerMemoryNote(username: string): string {
    const profile = this.viewerProfiles.get(username.trim());
    if (!profile) return "";
    const parts: string[] = [];
    if (profile.comments.length > 0) {
      parts.push(`pernah komentar: "${profile.comments.slice(-2).join('" | "')}"`);
    }
    if (profile.gifts.length > 0) {
      parts.push(`pernah kirim gift: ${profile.gifts.slice(-2).join(", ")}`);
    }
    return parts.length > 0 ? `Ingatan tentang @${username}: ${parts.join("; ")}.` : "";
  }

  private pickFreshItem(pool: string[], used: Set<number>): string {
    if (used.size >= pool.length) {
      used.clear();
    }
    const available: number[] = [];
    for (let i = 0; i < pool.length; i += 1) {
      if (!used.has(i)) available.push(i);
    }
    const chosenIdx = available[Math.floor(Math.random() * available.length)] ?? 0;
    used.add(chosenIdx);
    return pool[chosenIdx];
  }

  registerViewer(username: string, now = Date.now()): void {
    const clean = username.trim();
    if (!clean || clean.toLowerCase() === "penonton") return;
    this.viewerLastSeen.set(clean, now);
  }

  syncRealtimeViewers(names: string[], viewerCount: number, now = Date.now()): void {
    if (viewerCount <= 0) {
      this.viewerLastSeen.clear();
      return;
    }
    const activeSet = new Set<string>();
    for (const raw of names) {
      const clean = raw.trim();
      if (!clean || clean.toLowerCase() === "penonton") continue;
      activeSet.add(clean);
      this.viewerLastSeen.set(clean, now);
    }
    // Prune viewers who are not in the latest room snapshot and haven't interacted in 90s
    for (const [name, lastSeen] of this.viewerLastSeen.entries()) {
      if (!activeSet.has(name) && now - lastSeen > 90_000) {
        this.viewerLastSeen.delete(name);
      }
    }
  }

  getActiveViewers(maxCount = 20, now = Date.now(), maxAgeMs = 15 * 60 * 1000): string[] {
    const recent: Array<[string, number]> = [];
    for (const [name, lastSeen] of this.viewerLastSeen.entries()) {
      if (now - lastSeen <= maxAgeMs) {
        recent.push([name, lastSeen]);
      }
    }
    recent.sort((a, b) => b[1] - a[1]);
    return recent.slice(0, maxCount).map(([name]) => name);
  }

  pickUnseenViewers(maxCount = 3, now = Date.now(), maxAgeMs = 15 * 60 * 1000): string[] {
    const candidates: string[] = [];
    for (const [name, lastSeen] of this.viewerLastSeen.entries()) {
      if (now - lastSeen > maxAgeMs) continue;
      const greetedAt = this.viewerGreetedAt.get(name) ?? 0;
      if (now - greetedAt >= this.viewerGreetCooldownMs) {
        candidates.push(name);
      }
    }
    const picked = candidates.slice(0, maxCount);
    for (const name of picked) {
      this.viewerGreetedAt.set(name, now);
    }
    return picked;
  }

  isSpam(text?: string): boolean {
    if (!text) return false;
    const trimmed = text.trim();
    if (!trimmed) return true;
    if (SPAM_REGEX.test(trimmed)) return true;
    // Pure punctuation/symbols (e.g. "-", "...", "???") or excessive single-char flood ("aaaaaaaa")
    if (/^[\s\-_.!?~*`'"()+=\\/]+$/.test(trimmed)) return true;
    if (/(.)\1{7,}/i.test(trimmed)) return true;
    return false;
  }

  enqueueEvent(event: LiveEvent): boolean {
    if (event.user) {
      this.registerViewer(event.user, event.timestamp);
    }
    if (event.type === "comment" && this.isSpam(event.text)) {
      return false;
    }
    if (event.user && event.user.toLowerCase() !== "penonton") {
      const key = event.user.trim();
      let prof = this.viewerProfiles.get(key);
      if (!prof) {
        if (this.viewerProfiles.size >= 150) {
          const oldest = this.viewerProfiles.keys().next().value;
          if (oldest) this.viewerProfiles.delete(oldest);
        }
        prof = { comments: [], gifts: [], lastSeen: event.timestamp };
        this.viewerProfiles.set(key, prof);
      }
      // Drop rapid duplicate comment spam from the same user within 15s
      if (
        event.type === "comment" &&
        event.text &&
        event.timestamp - prof.lastSeen < 15_000 &&
        prof.comments.some((c) => c.toLowerCase() === event.text!.trim().slice(0, 80).toLowerCase())
      ) {
        prof.lastSeen = event.timestamp;
        return false;
      }
      prof.lastSeen = event.timestamp;
      if (event.type === "comment" && event.text) {
        prof.comments.push(event.text.slice(0, 80));
        if (prof.comments.length > 4) prof.comments = prof.comments.slice(-4);
      } else if (event.type === "gift") {
        prof.gifts.push(`${event.giftName ?? "Gift"} x${event.giftCount ?? 1}`);
        if (prof.gifts.length > 4) prof.gifts = prof.gifts.slice(-4);
      }
    }
    // Keep queue bounded with balanced slots so gift/join storms never starve comments
    if (this.queue.length >= 60) {
      const gifts = this.queue.filter((e) => e.type === "gift").slice(-20);
      const comments = this.queue
        .filter((e) => e.type === "comment")
        .sort((a, b) => a.priority - b.priority || b.timestamp - a.timestamp)
        .slice(0, 25);
      const others = this.queue
        .filter((e) => e.type !== "gift" && e.type !== "comment")
        .slice(-10);
      this.queue.length = 0;
      this.queue.push(...gifts, ...comments, ...others);
    }
    this.queue.push({ ...event, priority: computePriority(event) });
    return true;
  }

  nextEvent(): LiveEvent | null {
    if (this.queue.length === 0) return null;
    this.queue.sort((a, b) => a.priority - b.priority || a.timestamp - b.timestamp);
    const item = this.queue.shift();
    if (!item) return null;
    const { priority: _p, ...event } = item;
    return event;
  }

  nextEventOfType(type: LiveEventType, preferNewest = false): LiveEvent | null {
    const matches = this.queue
      .map((item, idx) => ({ item, idx }))
      .filter(({ item }) => item.type === type);
    if (matches.length === 0) return null;

    matches.sort((a, b) => {
      if (a.item.priority !== b.item.priority) return a.item.priority - b.item.priority;
      return preferNewest
        ? b.item.timestamp - a.item.timestamp
        : a.item.timestamp - b.item.timestamp;
    });

    const chosen = matches[0];
    this.queue.splice(chosen.idx, 1);
    const { priority: _p, ...event } = chosen.item;
    return event;
  }

  pickMixedComments(count: number, excludeUsers: Set<string> = new Set()): LiveEvent[] {
    const commentEntries = this.queue
      .map((item, idx) => ({ item, idx }))
      .filter(({ item }) => item.type === "comment" && Boolean(item.text));
    if (commentEntries.length === 0) return [];

    const picked: LiveEvent[] = [];
    const usedUsers = new Set<string>();

    // Helper to remove chosen entry from this.queue by original reference
    const takeEntry = (entry: { item: LiveEvent & { priority: number } }): LiveEvent => {
      const qIdx = this.queue.indexOf(entry.item);
      if (qIdx !== -1) this.queue.splice(qIdx, 1);
      const { priority: _p, ...ev } = entry.item;
      if (ev.user) usedUsers.add(ev.user);
      return ev;
    };

    // 1st slot: prefer a fresh user (not recently answered), mixing priority & randomness
    let pool = commentEntries.filter((e) => !excludeUsers.has(e.item.user));
    if (pool.length === 0) pool = commentEntries;

    if (pool.length > 0 && picked.length < count) {
      const highPri = pool.filter((e) => e.item.priority === 1);
      const first =
        highPri.length > 0 && Math.random() < 0.65
          ? highPri[Math.floor(Math.random() * highPri.length)]
          : pool[Math.floor(Math.random() * pool.length)];
      picked.push(takeEntry(first));
    }

    // 2nd+ slot: pick a random comment from a different user so casual viewers get read too
    while (picked.length < count) {
      const remaining = this.queue
        .map((item, idx) => ({ item, idx }))
        .filter(
          ({ item }) =>
            item.type === "comment" &&
            Boolean(item.text) &&
            !usedUsers.has(item.user)
        );
      const freshRemaining = remaining.filter((e) => !excludeUsers.has(e.item.user));
      const candidates = freshRemaining.length > 0 ? freshRemaining : remaining;
      if (candidates.length === 0) break;
      const chosen = candidates[Math.floor(Math.random() * candidates.length)];
      picked.push(takeEntry(chosen));
    }

    return picked;
  }

  getQueueSize(): number {
    return this.queue.length;
  }

  async fetchTrendingRepos(limit = 5, now = Date.now()): Promise<TrendingRepo[]> {
    if (this.cachedRepos.length > 0 && now - this.reposFetchedAt < this.repoCacheTtlMs) {
      return this.cachedRepos.slice(0, limit);
    }
    const sinceDate = new Date(now - 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const url = `https://api.github.com/search/repositories?q=created:>${sinceDate}&sort=stars&order=desc&per_page=${Math.min(10, limit)}`;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const res = await fetch(url, {
        headers: {
          Accept: "application/vnd.github+json",
          "User-Agent": "Nika-AI-Zythera-Host"
        },
        signal: controller.signal
      });
      clearTimeout(timer);
      if (!res.ok) throw new Error(`GitHub API ${res.status}`);
      const data = (await res.json()) as {
        items?: Array<{
          full_name: string;
          description: string | null;
          language: string | null;
          stargazers_count: number;
          html_url: string;
        }>;
      };
      const repos = (data.items ?? []).map((r) => ({
        fullName: r.full_name,
        description: (r.description ?? "Open-source repository trending minggu ini.").slice(0, 180),
        language: r.language ?? "Multi-language",
        stars: r.stargazers_count ?? 0,
        url: r.html_url
      }));
      if (repos.length > 0) {
        this.cachedRepos = repos;
        this.reposFetchedAt = now;
        return repos.slice(0, limit);
      }
    } catch {
      // Fallback gracefully when offline or rate-limited
    }
    return FALLBACK_REPOS.slice(0, limit);
  }

  async buildIdleHostTurn(
    now = Date.now(),
    options?: { maxViewerAgeMs?: number }
  ): Promise<IdleHostTurn> {
    const maxViewerAgeMs = options?.maxViewerAgeMs ?? 15 * 60 * 1000;
    const slot = this.idleStep % 4;
    this.idleStep += 1;
    const activeViewers = this.getActiveViewers(10, now, maxViewerAgeMs);
    const viewerRosterNote =
      activeViewers.length > 0
        ? ` Penonton aktif saat ini: ${activeViewers.join(", ")}. DILARANG mengarang nama di luar daftar ini.`
        : " Belum ada nama penonton aktif terdeteksi, jadi jangan menyebut atau mengarang nama orang.";

    if (slot === 0) {
      const repo = FALLBACK_REPOS[this.repoCursor % FALLBACK_REPOS.length];
      this.repoCursor += 1;
      const topic = this.pickFreshItem(ZYTHERA_TOPICS, this.usedTopicIndices);
      return {
        kind: "repo_teardown",
        repo,
        prompt: `[Situasi Live] Suasana chat lagi tenang (Nika Zythera). Ngobrol cerewet 2–3 kalimat yang cerdas, nyambung dengan konteks obrolan terakhir kalau masih relevan, dan natural seperti host manusia (inspirasi segar kalau butuh topik baru: "${topic}", jangan kaku seperti membaca skrip, jangan bahas coding/AI).${viewerRosterNote}`
      };
    }

    if (slot === 1) {
      const viewers = this.pickUnseenViewers(2, now, maxViewerAgeMs);
      if (viewers.length > 0) {
        const names = viewers.join(" dan ");
        return {
          kind: "greet_viewers",
          viewers,
          prompt: `[Situasi Live] Penonton aktif ${names} ada di room. Sapa mereka dengan ceria, tengil manis, dan ajak ngobrol 2 kalimat nyambung (jangan bawa-bawa obrolan penonton lain yang nggak mereka ikuti).`
        };
      }
    }

    if (slot === 2) {
      const q = this.pickFreshItem(QA_PROMPTS, this.usedQaIndices);
      this.qaCursor += 1;
      return {
        kind: "qa_prompt",
        prompt: `[Situasi Live] Chat lagi sepi sebentar. Lempar opini pintar/lucu 2–3 kalimat lalu pancing penonton ikut jawab dari inspirasi: "${q}" (natural seperti host seru, nyambung dengan suasana live sekarang).${viewerRosterNote}`
      };
    }

    const topic = this.pickFreshItem(ZYTHERA_TOPICS, this.usedTopicIndices);
    this.topicCursor += 1;
    return {
      kind: "zythera_topic",
      prompt: `[Situasi Live] Chat agak kalem. Cerita spontan 2–3 kalimat yang cerdas, ekspresif, dan bikin penasaran terinspirasi dari "${topic}" — tetap nyambung dengan gaya ngobrol sebelumnya tanpa nada promosi atau bahas coding/AI.${viewerRosterNote}`
    };
  }
}
