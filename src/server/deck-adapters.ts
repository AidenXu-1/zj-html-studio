import type { DeckState } from "../presentation/deck-state";

export interface AdapterSnapshot {
  state: DeckState;
  elements: Array<Element | null>;
  navigation: "adapter" | "observe";
  stepOnly?: boolean;
  go?: (page: number) => void;
  goToFragment?: (fragment: number) => void;
}

/** Serialized into the isolated course frame. No imports or host objects at runtime. */
/* eslint-disable @typescript-eslint/unbound-method -- Captured DOM intrinsics are called with explicit receivers via Reflect.apply. */
export function createDeckAdapters(): (validatedNumberedDeck?: boolean) => AdapterSnapshot | null {
  const apply = Reflect.apply.bind(Reflect);
  const attr = Element.prototype.getAttribute;
  const rect = Element.prototype.getBoundingClientRect;
  const click = HTMLElement.prototype.click;
  const walker = document.createTreeWalker.bind(document);
  const now = performance.now.bind(performance);
  const style = getComputedStyle.bind(window);
  let deadline = 0;
  const text = Object.getOwnPropertyDescriptor(CharacterData.prototype, "data")!.get!;
  const get = (el: Element, name: string): string => String(apply(attr, el, [name]) ?? "");
  const words = (el: Element): string[] => get(el, "class").split(/\s+/);
  const content = (el: Element): string => {
    const nodes = walker(el, NodeFilter.SHOW_TEXT);
    let result = "";
    for (let count = 0; count < 100 && result.length < 1_024 && nodes.nextNode(); count++) {
      result += String(apply(text, nodes.currentNode, [])).slice(0, 1_024 - result.length);
    }
    return result.trim();
  };
  const record = (value: unknown): Record<string, unknown> | null => (typeof value === "object" || typeof value === "function") && value !== null ? value as Record<string, unknown> : null;
  const call = (obj: Record<string, unknown>, method: string, args: unknown[] = []): unknown => typeof obj[method] === "function" ? apply(obj[method] as (...args: unknown[]) => unknown, obj, args) : undefined;
  const elements = (value: unknown): Element[] | null => {
    if (!Array.isArray(value) || value.length < 2 || value.length > 500) return null;
    return value.every(el => el instanceof Element && el.ownerDocument === document && el.isConnected) ? value as Element[] : null;
  };
  const title = (el: Element | null): string => {
    if (!el) return "";
    const w = walker(el, NodeFilter.SHOW_ELEMENT);
    for (let count = 0; count < 100 && w.nextNode(); count++) {
      if (now() > deadline) return "";
      const h = w.currentNode as Element;
      if (/^H[1-3]$/.test(h.tagName)) return content(h).replace(/\s+/g, " ").slice(0, 160);
    }
    return "";
  };
  const snapshot = (adapter: "reveal" | "swiper" | "dom", list: Array<Element | null>, current: number, go?: (page: number) => void): AdapterSnapshot | null => {
    if (list.length < 2 || list.length > 500 || !Number.isInteger(current) || current < 1 || current > list.length) return null;
    return { state: { adapter, canNavigate: Boolean(go), current,
      pages: list.map((el,i) => ({ hash:`#@zj/${adapter}/${i+1}`, title:title(el) })) },
    elements:list, navigation:go ? "adapter" : "observe", go };
  };
  const dominant = (el: Element): boolean => {
    const r = apply(rect, el, []);
    // A carousel embedded in a scrolling article is not the document's deck.
    // Allow modest navigation/margins, but require one viewport-sized stage.
    const page = document.documentElement;
    const clipped = (axis: "overflowX" | "overflowY"): boolean => [page, document.body]
      .some(root => ["hidden", "clip"].includes(style(root)[axis]));
    // An outer hidden root can still contain a scrolling body/article shell.
    for (let parent = el.parentElement; parent; parent = parent.parentElement) {
      const cs = style(parent);
      if ((["auto", "scroll"].includes(cs.overflowY) && parent.scrollHeight > parent.clientHeight * 1.25)
        || (["auto", "scroll"].includes(cs.overflowX) && parent.scrollWidth > parent.clientWidth * 1.25)) return false;
    }
    // A fixed presentation canvas can fit one viewport axis and leave large
    // margins on the other when Obsidian sidebars make the preview tall/narrow.
    // Require an author-scaled canvas fitting the viewport; small embedded
    // carousels and scrolling articles still fail the existing checks below.
    const fittedCanvas = style(el).transform !== "none" && r.width > 0 && r.height > 0
      && r.width <= innerWidth * 1.05 && r.height <= innerHeight * 1.05
      && (r.width >= innerWidth * .7 || r.height >= innerHeight * .7);
    return (r.width >= innerWidth * .5 && r.height >= innerHeight * .45 || fittedCanvas)
      && (clipped("overflowY") || Math.max(page.scrollHeight, document.body.scrollHeight) <= innerHeight * 1.25)
      && (clipped("overflowX") || Math.max(page.scrollWidth, document.body.scrollWidth) <= innerWidth * 1.25);
  };
  return (validatedNumberedDeck = false) => {
    if (!document.body) return null;
    const started = now();
    deadline = started + 24;
    const all: Element[] = [];
    const w = walker(document.body, NodeFilter.SHOW_ELEMENT);
    while (w.nextNode()) {
      if (all.length >= 15_000 || (all.length % 100 === 0 && now() - started > 12)) return null;
      all.push(w.currentNode as Element);
    }
    const revealRoots = all.filter(el => /(?:^|\s)reveal(?:\s|$)/.test(get(el,"class")));
    const reveal = record((window as unknown as Record<string, unknown>).Reveal);
    try {
      if (revealRoots.length > 0) {
        if (!reveal || revealRoots.length !== 1 || !dominant(revealRoots[0]!)) return null;
        const slides = elements(call(reveal,"getSlides"));
        const current = call(reveal,"getCurrentSlide");
        if (slides && new Set(slides).size === slides.length && slides.every(el => revealRoots[0]!.contains(el))) {
          const indices = slides.map(el => record(call(reveal,"getIndices",[el])));
          const valid = indices.every(i => i && Number.isInteger(i.h) && Number(i.h) >= 0 && Number(i.h) < 500
            && (i.v === undefined || Number.isInteger(i.v) && Number(i.v) >= 0 && Number(i.v) < 500));
          if (valid && call(reveal,"getTotalSlides") === slides.length) {
            const deck = snapshot("reveal",slides,slides.indexOf(current as Element)+1,
              typeof reveal.slide === "function" ? page => { const i=indices[page-1]!; call(reveal,"slide",[i.h,i.v ?? 0]); } : undefined);
            if (deck?.go) {
              // Fragment positions are local to a Reveal slide, not extra pages.
              const active = indices[deck.state.current - 1]!;
              let fragment = active.f;
              if (fragment === undefined) {
                try { fragment = record(call(reveal, "getIndices"))?.f; }
                catch { /* Some compatible controllers require a slide argument. */ }
              }
              if (typeof fragment === "number" && Number.isSafeInteger(fragment) && fragment >= -1 && fragment < 500) {
                deck.state.fragment = fragment;
                deck.goToFragment = step => { call(reveal, "slide", [active.h, active.v ?? 0, step]); };
              }
            }
            return deck;
          }
        }
        return null;
      }
      const swipers = all.filter(el => record((el as unknown as Record<string, unknown>).swiper) && dominant(el));
      if (swipers.length > 1) return null;
      if (swipers.length === 1) {
        const root = swipers[0]!;
        const swiper = record((root as unknown as Record<string, unknown>).swiper)!;
        const params = record(swiper.params);
        if (swiper.destroyed || params?.slidesPerView !== undefined && params.slidesPerView !== 1) return null;
        const collection = record(swiper.slides);
        if (!collection || !Number.isInteger(collection.length) || Number(collection.length) < 1 || Number(collection.length) > 500) return null;
        const list = elements(Array.from({ length: Number(collection.length) }, (_, i) => collection[String(i)]));
        if (!list || list.some(el => !root.contains(el))) return null;
        const virtual = record(swiper.virtual), virtualSlides = virtual?.slides;
        const mapped = new Map<number, Element>();
        const loop = Boolean(params?.loop);
        const indexed = loop || Boolean(params && record(params.virtual)?.enabled);
        for (const [index,el] of list.entries()) {
          const raw = get(el,"data-swiper-slide-index");
          const n = indexed ? (/^\d{1,3}$/.test(raw) ? Number(raw) : -1) : index;
          if(n < 0 || n >= 500) return null;
          if (!mapped.has(n) || !words(el).includes("swiper-slide-duplicate")) mapped.set(n,el);
        }
        const total = Array.isArray(virtualSlides) && record(params?.virtual)?.enabled ? virtualSlides.length : mapped.size;
        if (total < 2 || total > 500 || [...mapped.keys()].some(n => n >= total)) return null;
        if (!record(params?.virtual)?.enabled && mapped.size !== Math.max(...mapped.keys()) + 1) return null;
        const method = loop ? "slideToLoop" : "slideTo";
        const active = list.filter(el => words(el).includes("swiper-slide-active"));
        if (active.length !== 1) return null;
        const current = indexed ? Number(get(active[0]!, "data-swiper-slide-index")) : list.indexOf(active[0]!);
        return snapshot("swiper",Array.from({length:total},(_,i)=>mapped.get(i) ?? null),current+1,
          typeof swiper[method] === "function" ? page => { call(swiper,method,[page-1]); } : undefined);
      }
    } catch { return null; }
    // Numbered IDs describe order, not a working hash router. They may use
    // ordinary buttons; keep strict continuity before offering that adapter.
    const numbered = all.filter(el => /(?:^|\s)slide(?:\s|$)/.test(get(el,"class")) && /^(p|slide-)\d+$/i.test(get(el,"id")));
    if (numbered.length) {
      const ids = numbered.map(el => /^(p|slide-)(\d+)$/i.exec(get(el,"id"))!);
      const first = Number(ids[0]![2]);
      if (first === 1 && !validatedNumberedDeck) return null;
      const continuous = (first === 0 || first === 1) && ids.length >= 2
        && ids.every((id,i) => id[1]!.toLowerCase() === ids[0]![1]!.toLowerCase() && Number(id[2]) === i + first);
      if (!continuous) return null;
    }
    const groups = new Map<Element,Element[]>();
    const isPage = (el: Element): boolean => el.tagName === "SECTION"
      || /(?:^|\s)(?:slide|page|screen|slide-page|slidev-page)(?:\s|$)/.test(get(el,"class")) || Boolean(get(el,"data-slide"));
    const add = (el: Element): void => {
      const parent=el.parentElement;
      if(!parent) return;
      const group=groups.get(parent) ?? [];
      if(!group.includes(el)) group.push(el);
      groups.set(parent,group);
    };
    for(const el of all){
      if(!el.parentElement || !isPage(el)) continue;
      add(el);
      // Some authors put visibility and animation on a wrapper, while the
      // semantic slide inside it owns a fixed-size canvas. Lift only a single
      // direct page child; the same stage/visibility/ambiguity checks still apply.
      const parent=el.parentElement;
      if(!isPage(parent) && parent.children.length <= 16
        && Array.from(parent.children).filter(isPage).length === 1) add(parent);
    }
    const matches: Array<{list:Element[];current:number}> = [];
    for(const [parent,list] of groups){
      if (list.length < 2 || list.length > 500) continue;
      // The legacy reader independently proved every numbered slide and one
      // active page. A short slide can fill 50% of the preparation viewport but
      // just 30% of the audience viewport. Keep the same author controls in both.
      const sameNumberedDeck = validatedNumberedDeck && numbered.length === list.length
        && list.every((element, index) => element === numbered[index]);
      if (!sameNumberedDeck && !dominant(parent)) continue;
      const semantic = /(?:^|[\s_-])(deck|slides|presentation|stage|slidev)(?:$|[\s_-])/i.test(get(parent,"id")+" "+get(parent,"class"))
        || list.every(el => words(el).some(c => ["slide","slide-page","slidev-page"].includes(c)));
      if (!semantic) continue;
      let current=0, invalid=false;
      for(const [i,el] of list.entries()){
        const cs=style(el);
        const hidden = el.hasAttribute("hidden") || get(el,"aria-hidden")==="true" || cs.display==="none" || cs.visibility==="hidden" || Number(cs.opacity)===0;
        const active = !hidden;
        if(active){if(current){invalid=true;break;} current=i+1;}
        else if(!hidden){invalid=true;break;}
        if(now()-started>24) return null;
      }
      if(!invalid && current) matches.push({list,current});
    }
    if(matches.length!==1) return null;
    const {list,current}=matches[0]!;
    // Counters corroborate structure; conflicting fractions never invent pages.
    const counters = all.filter(el=>/^(page[-_]?counter|slide[-_]?counter|page[-_]?number|pagination)$/i.test(get(el,"id")));
    for(const el of counters){const m=/^(\d{1,3})\s*[/／]\s*(\d{1,3})$/.exec(content(el));if(m&&(Number(m[1])!==current||Number(m[2])!==list.length))return null;}
    let direct: ((page: number) => void) | undefined;
    try {
      const author=record((window as unknown as Record<string,unknown>).__deck);
      const show=author?.show;
      if (author?.count===list.length && typeof show==="function") direct=(page:number)=>{
        // The author contract is zero based. Acknowledgement still comes from
        // the visible DOM, never from the return value of this call.
        try { apply(show,author,[page-1]); } catch { /* An author error cannot acknowledge a page. */ }
      };
    } catch { /* Throwing author getters must not disable ordinary controls. */ }
    // Only inspect fallback controls if there is no validated direct jump.
    // Index anchors once: an outline can have one control for every page.
    if (direct) return snapshot("dom",list,current,direct);
    const anchors = new Map<string, Element>();
    const prev: Element[] = [], next: Element[] = [];
    for (const el of all) {
      if (el.tagName === "A") {
        const href = get(el,"href");
        if (!anchors.has(href)) anchors.set(href, el);
      } else if (el.tagName !== "BUTTON" && get(el,"role") !== "button") continue;
      const labels = [get(el,"id"),get(el,"aria-label"),get(el,"title"),content(el)].map(s=>s.trim().toLowerCase());
      if (labels.some(s=>/^(prev|previous|prev-btn|prevbtn|previous slide|上一页|上一张|‹|←|❮)$/.test(s))) prev.push(el);
      if (labels.some(s=>/^(next|next-btn|nextbtn|next slide|下一页|下一张|›|→|❯)$/.test(s))) next.push(el);
    }
    const links = list.map(el => { const id = get(el,"id"); return id ? anchors.get("#" + id) : undefined; });
    if (links.every(Boolean)) return snapshot("dom",list,current,page=>{apply(click,links[page-1]!,[]);});
    if (prev.length!==1 || next.length!==1) return snapshot("dom",list,current);
    const deck = snapshot("dom",list,current,page=>{apply(click,page>current?next[0]!:prev[0]!,[]);});
    if (deck) deck.stepOnly = true;
    return deck;
  };
}

/* eslint-enable @typescript-eslint/unbound-method -- End of isolated DOM adapter. */
