// 글 사이의 연결(2026-12-11). 홈·가이드 목록·글 아래에서 대표 글과 관련 글로 이어 준다.
// 왜: 홈은 최신 글 3편만, 글 아래는 같은 분류의 최신 글 3편만 걸려 있어 「혜화 연극 추천」 같은 핵심 글이 링크를 거의 받지 못했다
//     (12/11 점검: 공개 글 114편 중 25편이 다른 글 본문에서 링크를 받지 못함). 검색엔진은 링크가 없는 글을 덜 중요하게 본다.
import { GUIDE_HUBS } from './data.mjs';

const grams = s => { const t = String(s || '').replace(/[\s,·?]+/g, ''); const g = new Set(); for (let i = 0; i < t.length - 1; i++) g.add(t.slice(i, i + 2)); return g; };
const jac = (a, b) => { let n = 0; a.forEach(x => b.has(x) && n++); return n / Math.max(1, a.size + b.size - n); };
const HUB = new Set(GUIDE_HUBS.flatMap(g => g.items.map(i => i[1])));

// 글마다 card(카드 3편)·more(글자 링크)를 붙인다. 받는 링크가 2개 미만인 글이 없도록 가장 비슷한 글의 more 에 더한다.
export function linkPosts(posts) {
  const by = new Map(posts.map(p => [p.slug, p]));
  const meta = new Map(posts.map(p => [p.slug, { g: grams(p.title + p.keyword + p.tags.join('')), links: new Set([...p.main.matchAll(/\]\(blog\/([a-z0-9-]+)\//g)].map(m => m[1])) }]));
  const score = (a, b) => jac(meta.get(a.slug).g, meta.get(b.slug).g) * 6 + (a.show && a.show === b.show ? 1.2 : 0) + (a.category === b.category ? .5 : 0)
    + (HUB.has(b.slug) ? .5 : 0) + (b.rules === 'v2' ? .3 : 0) - (meta.get(a.slug).links.has(b.slug) ? .8 : 0); // 본문에서 이미 링크한 글은 뒤로
  const inbound = new Map(posts.map(p => [p.slug, 0]));
  const sorted = new Map();
  for (const p of posts) {
    const s = posts.filter(x => x !== p).map(x => [x, score(p, x)]).sort((a, b) => b[1] - a[1]).map(x => x[0]);
    sorted.set(p.slug, s);
    p.card = s.slice(0, 3); p.more = s.slice(3, 8);
    for (const l of new Set([...meta.get(p.slug).links, ...p.card.map(x => x.slug), ...p.more.map(x => x.slug)])) if (inbound.has(l)) inbound.set(l, inbound.get(l) + 1);
  }
  for (const p of posts) {
    for (const x of sorted.get(p.slug)) {
      if (inbound.get(p.slug) >= 3) break;
      if (x.card.includes(p) || x.more.includes(p) || x.more.length >= 8) continue;
      x.more.push(p); inbound.set(p.slug, inbound.get(p.slug) + 1);
    }
  }
  return { by, inbound };
}

// 대표 글 묶음(공개된 글만)
export const hubGroups = posts => { const by = new Map(posts.map(p => [p.slug, p])); return GUIDE_HUBS.map(g => ({ t: g.t, items: g.items.filter(([, s]) => by.has(s)).map(([k, s]) => ({ k, p: by.get(s) })) })).filter(g => g.items.length); };

// 공연 페이지 「관련 가이드」: 작품 안내 → 후기 → 가격 순, 나머지는 최신순
const FIRST = [/-guide$/, /-review$|^paroot-reviews$/, /-price$/, /-booking$/, /-story$|-characters$/];
export const showGuides = (posts, slug) => {
  const own = posts.filter(p => p.show === slug), rank = p => { const i = FIRST.findIndex(re => re.test(p.slug)); return i < 0 ? 9 : i; };
  return own.sort((a, b) => rank(a) - rank(b));
};
