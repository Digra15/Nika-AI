export type LiveEventType = "gift" | "comment" | "follow" | "join" | "like";

export interface LiveEvent {
  type: LiveEventType;
  user: string;
  text?: string;
  giftName?: string;
  giftCount?: number;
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
  "Hermes dari Nous Research untuk workflow agent otonom",
  "9Router untuk routing multi-model LLM biar hemat dan stabil",
  "DeepSeek Harness untuk eksperimen agent lokal",
  "REA MCP buat reverse engineering praktis",
  "n8n plus Gemini untuk bikin bot WhatsApp AI tanpa ribet",
  "FFmpeg Skill buat otomasi editing video cepat"
];

const QA_PROMPTS = [
  "Kalian lagi belajar bahasa pemrograman apa nih, atau masih bingung mulai dari mana? Coba tulis di komentar!",
  "Menurut kalian, AI agent bakal ngegantiin kerjaan coding rutin atau malah bikin satu dev bisa kerja sepuluh kali lebih cepat? Tulis pendapat kalian di komentar!",
  "Kalau ada satu tugas harian di laptop yang paling pengen kamu otomasi pakai AI, apa itu? Drop di komentar, nanti aku bedah caranya!",
  "Tim Python, TypeScript, atau masih ngulik no-code kayak n8n nih? Absen dulu dong di kolom komentar!"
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
  private cachedRepos: TrendingRepo[] = [];
  private reposFetchedAt = 0;
  private repoCursor = 0;
  private idleStep = 0;
  private qaCursor = 0;
  private topicCursor = 0;

  private readonly viewerGreetCooldownMs = 5 * 60 * 1000;
  private readonly repoCacheTtlMs = 30 * 60 * 1000;

  registerViewer(username: string, now = Date.now()): void {
    const clean = username.trim();
    if (!clean) return;
    this.viewerLastSeen.set(clean, now);
  }

  pickUnseenViewers(maxCount = 3, now = Date.now()): string[] {
    const candidates: string[] = [];
    for (const [name, lastSeen] of this.viewerLastSeen.entries()) {
      if (now - lastSeen > 15 * 60 * 1000) continue;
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
    return SPAM_REGEX.test(text);
  }

  enqueueEvent(event: LiveEvent): boolean {
    if (event.user) {
      this.registerViewer(event.user, event.timestamp);
    }
    if (event.type === "comment" && this.isSpam(event.text)) {
      return false;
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

  async buildIdleHostTurn(now = Date.now()): Promise<IdleHostTurn> {
    const slot = this.idleStep % 4;
    this.idleStep += 1;

    if (slot === 0) {
      const repos = await this.fetchTrendingRepos(5, now);
      const repo = repos[this.repoCursor % repos.length];
      this.repoCursor += 1;
      return {
        kind: "repo_teardown",
        repo,
        prompt: [
          `Sebagai Nika, host live santai dari tim Zythera (zythera.ai.id), jangan pernah menyebut "chat sepi" secara kaku. Ajak penonton ngobrol dulu secara natural, misalnya: tanya mereka lagi pada ngulik apa, lalu transisi santai "sambil nunggu kalian komen, kita bahas apa ya, oke aku coba bedah satu repo yang lagi trending nih".`,
          `Repo: ${repo.fullName} (${repo.language}${repo.stars > 0 ? `, ${repo.stars} stars` : ""}).`,
          `Deskripsi: ${repo.description}`,
          `Ceritakan dengan gaya ngobrol 2-3 kalimat pendek bertanda baca rapi (titik, koma, tanda tanya): masalah apa yang diselesaikan, kapan layak dipakai, lalu ajak penonton komentar pendapat mereka.`
        ].join("\n")
      };
    }

    if (slot === 1) {
      const viewers = this.pickUnseenViewers(3, now);
      if (viewers.length > 0) {
        const names = viewers.join(", ");
        return {
          kind: "greet_viewers",
          viewers,
          prompt: `Sapa penonton yang baru hadir dengan santai dan akrab seperti host manusia: ${names}. Tanyakan mereka lagi ngulik coding/AI apa hari ini dan ajak ramaikan kolom komentar dalam 1-2 kalimat.`
        };
      }
    }

    if (slot === 2) {
      const q = QA_PROMPTS[this.qaCursor % QA_PROMPTS.length];
      this.qaCursor += 1;
      return {
        kind: "qa_prompt",
        prompt: `Jangan sebut "chat sepi". Sambil nunggu komentar baru, ngobrol santai ke penonton seperti host manusia lalu lempar pertanyaan ini secara natural dengan intonasi ramah: "${q}" (1-2 kalimat pendek bertanda baca jelas).`
      };
    }

    const topic = ZYTHERA_TOPICS[this.topicCursor % ZYTHERA_TOPICS.length];
    this.topicCursor += 1;
    return {
      kind: "zythera_topic",
      prompt: `Jangan sebut "chat sepi". Sambil nunggu kalian komen, ajak penonton ngobrol dulu lalu ceritakan satu hal simpel dan jujur ala senior dev tentang "${topic}" dari zythera.ai.id (2 kalimat pendek bertanda baca rapi, tanpa gaya iklan), lalu tanya pendapat mereka.`
    };
  }
}
