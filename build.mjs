// 파릇 정적 사이트 빌드
//   node build.mjs                       → dist/ (운영: 검색 노출 허용)
//   node build.mjs --preview <주소>       → dist/ (미리보기: 모든 페이지 noindex, robots Disallow)
//   node build.mjs --out <폴더>           → 출력 폴더 변경
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = n => { const i = args.indexOf(n); return i > -1 ? args[i + 1] : null; };
const PREVIEW = opt('--preview');
if (PREVIEW) process.env.SITE_URL = PREVIEW;
const OUT = path.resolve(ROOT, opt('--out') || 'dist');

const D = await import('./src/data.mjs');
const { SITE, SHOWS, FAQ, VENUES, HISTORY, AWARDS, PRESS, BLOG_CATEGORIES, KEYWORDS, CORE_KEYWORDS, rankedPlays, ASOF, ASOF_LABEL, SHOWS_UPDATED, venueOf, priceFrom, totalReviews, avgRating, TOUR_CITIES, NOTICES, TODAY, noticeStatus, noticePeriod, sortedNotices } = D;
const { makeUrl, pageUrl, esc, won, jsonld } = await import('./src/lib.mjs');
const S = await import('./src/schema.mjs');
const { page } = await import('./src/layout.mjs');
const { loadNaverBlog, freshPosts } = await import('./tools/naver_blog.mjs');
const { setTracking } = await import('./src/analytics.mjs');
// 방문 분석 태그는 운영 빌드에서만(미리보기 데이터가 섞이지 않게). 점검용으로 미리보기에 켜려면 ANALYTICS_PREVIEW=1
setTracking(!PREVIEW || !!process.env.ANALYTICS_PREVIEW);
const { homeBody } = await import('./src/home.mjs');
const P = await import('./src/pages.mjs');
const { loadPosts, renderMarkdown } = await import('./tools/blog/lib.mjs');
const { linkPosts, hubGroups } = await import('./src/related.mjs');

const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date());
const nowKST = today + ' ' + new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date());

// ── 준비 ──
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const copyDir = (src, dst) => { fs.mkdirSync(dst, { recursive: true }); for (const e of fs.readdirSync(src, { withFileTypes: true })) { const s = path.join(src, e.name), d = path.join(dst, e.name); e.isDirectory() ? copyDir(s, d) : fs.copyFileSync(s, d); } };
copyDir(path.join(ROOT, 'assets'), path.join(OUT, 'assets'));
for (const f of ['favicon.ico']) if (fs.existsSync(path.join(ROOT, f))) fs.copyFileSync(path.join(ROOT, f), path.join(OUT, f));
const V = crypto.createHash('md5').update(fs.readFileSync(path.join(ROOT, 'assets/css/style.css'))).update(fs.readFileSync(path.join(ROOT, 'assets/js/app.js'))).digest('hex').slice(0, 8);

const write = (rel, html) => { const f = path.join(OUT, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, html); };
const pages = []; // sitemap용 {out, mod, pri}
const agency = !PREVIEW && SITE.agencyScript ? `<script src="${SITE.agencyScript}" async></script>` : '';

function emit({ out, title, description, body, schema, section, ogImage, ogType, published, mod = ASOF, pri = '0.7', bodyClass = '', keywords = [], coreKeywords = true, head = '' }) {
  const u = makeUrl(out);
  const url = pageUrl(out);
  const html = page({ title, description, url, schema, section, ogImage, ogType, published, v: V, noindex: !!PREVIEW, bodyClass, head, extraScripts: agency, keywords: coreKeywords ? [...new Set([...keywords, ...CORE_KEYWORDS, ...SHOWS.map(s => s.title)])] : keywords }, u, body(u));
  write(out, html);
  pages.push({ out, mod, pri });
}
const bc = items => S.breadcrumb(items.map(([name, rel]) => ({ name, url: SITE.url + rel })));

// ── 블로그 글 ──
const BLOG = path.join(ROOT, 'content/blog');
const posts = loadPosts(BLOG, { now: process.env.BUILD_NOW || nowKST }).map(p => {
  const link = h => h.startsWith('#') ? h : '../../' + h; // blog/<slug>/index.html 기준
  const r = renderMarkdown(p.main, link);
  const thumbRel = `assets/img/blog/${p.slug}.jpg`;
  const has = fs.existsSync(path.join(ROOT, thumbRel));
  if (!has) console.warn(`썸네일 없음 → 공연 커버로 대신: ${p.slug} (python tools/thumbs/build_thumbs.py)`);
  const show = p.show && SHOWS.find(s => s.slug === p.show);
  return { ...p, html: r.html, toc: r.toc, thumb: has ? thumbRel : `assets/img/shows/${show ? show.slug : 'hanbbeumsai'}/cover.webp`, ...bodyPhoto(p, show) };
});

// 본문 사진: 연결 공연의 무대 사진 한 장을 글마다 고정으로 고른다(slug 해시).
// 표지(썸네일)에 쓴 사진과 옛 제목 「비누향기」가 비치는 사진은 뺀다. 표지 고르는 규칙은 tools/thumbs/build_thumbs.py와 같다.
function bodyPhoto(p, show) {
  if (!show) return {};
  const gdir = path.join(ROOT, 'assets/img/shows', show.slug, 'gallery');
  if (!fs.existsSync(gdir)) return {};
  const files = fs.readdirSync(gdir).filter(f => f.endsWith('.webp') && !f.endsWith('-sm.webp')).sort();
  const h = BigInt('0x' + crypto.createHash('md5').update(p.slug).digest('hex'));
  const THUMB_SKIP = new Set(['shows/flirting/gallery/01.webp', 'shows/flirting/gallery/02.webp', 'shows/flirting/gallery/04.webp', 'shows/suspicious-roommate/gallery/04.webp']);
  let cover = p.thumb_img;
  if (!cover) {
    const tc = [`shows/${show.slug}/poster.webp`, ...files.map(f => `shows/${show.slug}/gallery/${f}`)];
    let i = Number(h % BigInt(tc.length));
    while (THUMB_SKIP.has(tc[i])) i = (i + 1) % tc.length;
    cover = tc[i];
  }
  const cands = files.filter(f => /^\d+\.webp$/.test(f)).map(f => `shows/${show.slug}/gallery/${f}`).filter(r => r !== cover && r !== 'shows/suspicious-roommate/gallery/04.webp');
  if (!cands.length) return {};
  const k = Number((h >> 8n) % BigInt(cands.length)), second = p.rules === 'v2' && cands.length > 1 ? cands[(k + 1) % cands.length] : null;
  return { bodyImg: 'assets/img/' + cands[k], bodyAlt: `${show.title} 공연 장면`, ...(second ? { bodyImg2: 'assets/img/' + second, bodyAlt2: `${venueOf(show).name}에서 공연하는 ${show.title}` } : {}) };
}
const { inbound } = linkPosts(posts);
const lastPost = posts[0]?.date || ASOF;
const SHOWS_MOD = SHOWS_UPDATED > ASOF ? SHOWS_UPDATED : ASOF; // 공연 페이지 lastmod

// 제목·설명에 함께 쓰는 공연 이름. 설명은 문장 단위로 잘라 끊긴 채 노출되지 않게 한다.
const ALL_SHOWS = ['한뼘사이', '사내연애 보고서', '플러팅', '수상한 룸메이트', '드랙인혜화', '늑대숲 또옹돼지 원정대', '피노키오야 노올자'].join(', ');
const SHOW_KW = { play: '대학로 연극·혜화 연극 공연추천.', kids: '대학로 어린이 뮤지컬 공연추천.', show: '대학로 심야 공연추천.' };
const fit = (parts, max = 155) => parts.reduce((a, x) => ((a + ' ' + x).length <= max ? a + ' ' + x : a));

// 공식 네이버 블로그 최근 글(오래된 글은 빼고 없으면 빈 목록)
const naverPosts = freshPosts(await loadNaverBlog(ROOT, SITE.channels.blog.rss), (process.env.BUILD_NOW || nowKST).slice(0, 10));

// ── 홈 ──
{
  const out = 'index.html', url = pageUrl(out);
  const t = SITE.name; // 네이버 「파릇」「주식회사 파릇」 검색에 홈이 걸리도록 상호만 쓴다(2026-12-11 요청). 대학로 연극 순위·추천은 shows/ 가 맡는다
  const d = `주식회사 파릇(PAROOT) 공식 홈페이지. 서울 대학로(혜화)에서 ${ALL_SHOWS}를 공연하는 공연 제작사 파릇의 작품·회차·가격·연극 예매를 안내합니다.`;
  emit({ out, pri: '1.0', mod: lastPost > ASOF ? lastPost : ASOF, bodyClass: 'home', title: t, description: d,
    keywords: ['주식회사 파릇', '(주)파릇', '파릇 홈페이지', '파릇 공식 홈페이지', '대학로 연극 추천', '혜화 연극 추천'], head: jsonld(S.channelOrg()),
    schema: S.graph(S.organization(), S.website(), S.webpage({ url, title: t, description: d }), S.showList(url), S.faqPage(FAQ.filter(f => f.pages.includes('home')), url)),
    body: u => homeBody(u, posts, naverPosts) });
}

// ── 공연 ──
{
  const out = 'shows/index.html', url = pageUrl(out);
  const t = '대학로 연극 순위·공연추천, 연극 예매 가격 비교 | 주식회사 파릇';
  const d = `${ALL_SHOWS}까지 파릇 공연 ${SHOWS.length}편의 관람평 순위·공연장·시간·가격을 비교하고 바로 연극 예매하세요. 서울 혜화역 연극 공연추천(${ASOF_LABEL} 기준).`;
  emit({ out, section: 'shows/', pri: '0.9', mod: SHOWS_MOD, title: t, description: d, keywords: ['대학로 연극 추천', '혜화 연극 추천', '대학로 공연', '대학로 어린이 뮤지컬'],
    schema: S.graph(S.organization(), S.website(), S.webpage({ url, title: t, description: d, type: 'CollectionPage' }), S.showList(url), bc([['홈', ''], ['공연', 'shows/']])),
    body: u => P.showsIndex(u) });
}
for (const s of SHOWS) {
  const out = `shows/${s.slug}/index.html`, url = pageUrl(out);
  const v = venueOf(s);
  const d = fit([`${s.full} 예매 안내.${s.status ? ` ${s.status}.` : ''} ${v.name}(혜화역 ${v.exit}번 출구), ${s.runtime}분, ${s.age.replace(/\(.*\)/, '')}, ${won(priceFrom(s))}부터.${s.rating ? ` 관람평 ${s.rating.count.toLocaleString('ko-KR')}건 ★${s.rating.avg.toFixed(2)}.` : ''} ${SHOW_KW[s.cat]}`, ...s.lead.split(/(?<=다\.)\s+/)]);
  const image = SITE.url + `assets/img/shows/${s.slug}/og.jpg`;
  // 검색 결과 제목 앞쪽에 최저가를 붙인다(가격은 data.mjs에서 계산 — 가격이 바뀌면 같이 바뀜)
  const [tHead, ...tRest] = s.seo.title.split(' | ');
  const title = [`${tHead} ${won(priceFrom(s))}부터`, ...tRest].join(' | ');
  emit({ out, section: 'shows/', pri: '0.9', mod: SHOWS_MOD, title: `${title} | 파릇`, description: d, ogImage: `assets/img/shows/${s.slug}/og.jpg`, keywords: s.seo.keywords,
    schema: S.graph(S.organization(), S.website(), S.webpage({ url, title: s.seo.title, description: d, image }), S.event(s, url, [image, SITE.url + `assets/img/shows/${s.slug}/poster.webp`]), bc([['홈', ''], ['공연', 'shows/'], [s.title, `shows/${s.slug}/`]]), S.faqPage(s.faq, url)),
    body: u => P.showPage(u, s, posts) });
}

// ── 안내 페이지 ──
const info = [
  { out: 'about/index.html', name: '파릇 소개', render: P.about, pri: '0.9', mod: '2026-12-11', type: 'AboutPage',
    title: '주식회사 파릇 회사소개·연혁 | 대학로 공연 제작사 파릇(PAROOT)', description: `주식회사 파릇은 2016년 어린이 뮤지컬 기획으로 시작해 ${ALL_SHOWS}를 공연하는 서울 대학로 공연 제작사입니다. 파릇의 작품, 연혁과 수상, 주소와 연락처를 한곳에서 확인하세요.`, keywords: ['주식회사 파릇', '(주)파릇', '파릇 회사소개', '파릇 연혁'], extra: () => [S.historyPage()], faq: 'about' },
  { out: 'visit/index.html', name: '오시는 길', render: P.visit, pri: '0.8',
    title: '혜화역 연극 공연장 오시는 길(출구별) | 주식회사 파릇', description: '혜화역 연극 공연장 안내. 라온아트홀(한뼘사이)·제나아트홀(사내연애 보고서)·라온씨어터(플러팅·늑대숲 또옹돼지 원정대)는 2번 출구, 서연아트홀(수상한 룸메이트·피노키오야 노올자)은 4번 출구, 뮤지컬펍 커튼콜(드랙인혜화)은 1번 출구에서 걸어서 5분 이내입니다.',
    extra: () => VENUES.map(v => ({ '@type': 'PerformingArtsTheater', name: v.name, address: { '@type': 'PostalAddress', streetAddress: v.addr.replace(/^서울 종로구 /, ''), addressLocality: '종로구', addressRegion: '서울특별시', addressCountry: 'KR' }, geo: { '@type': 'GeoCoordinates', latitude: v.lat, longitude: v.lng } })), faq: 'visit' },
  { out: 'notice/index.html', name: '공지사항·이벤트', render: P.notice, pri: '0.7',
    title: '대학로 연극 할인·이벤트·연극 예매 공지 | 주식회사 파릇', description: '대학로 연극 한뼘사이·사내연애 보고서·플러팅·수상한 룸메이트의 수험생·군인 할인, 리뷰·재관람 이벤트, 연극 예매·단체 관람 공지와 배우 오디션 공고를 모았습니다.',
    extra: () => [{ '@type': 'ItemList', name: '파릇 공지사항·이벤트', itemListElement: sortedNotices().map((n, i) => ({ '@type': 'ListItem', position: i + 1, url: `${SITE.url}notice/#${n.id}`, name: n.title.replace(/[「」]/g, '') })) }] },
  { out: 'news/index.html', name: '보도', render: P.news, pri: '0.5',
    title: '주식회사 파릇 언론 보도 | 대학로 연극 제작사 파릇', description: '주식회사 파릇이 만드는 대학로 연극 한뼘사이·사내연애 보고서·수상한 룸메이트(구 비누향기)의 캐스팅과 수상 등 언론에 소개된 이야기를 모았습니다.' },
  { out: 'contact/index.html', name: '문의', render: P.contact, pri: '0.6', type: 'ContactPage',
    title: '주식회사 파릇 문의 | 대학로 연극 단체 관람·초청 공연·제휴', description: `주식회사 파릇 문의처. 한뼘사이·사내연애 보고서·플러팅·수상한 룸메이트 등 대학로 연극 20인 이상 단체 관람, 기업·학교 초청 공연, 제휴는 ${SITE.email}, 대표전화 ${SITE.phone}. 배우 오디션은 ${SITE.audition}.`, faq: 'contact' },
  { out: 'faq/index.html', name: '자주 묻는 질문', render: P.faqPage, pri: '0.8',
    title: '대학로 연극 순위·연극 예매 자주 묻는 질문 | 주식회사 파릇', description: '대학로 연극 고르는 법과 순위, 연극 예매·당일 취소, 혜화역에서 공연장까지, 주차, 좌석까지 한뼘사이·사내연애 보고서·플러팅·수상한 룸메이트 등 파릇 공연 기준으로 답합니다.', faq: 'all' },
];
for (const it of info) {
  const url = pageUrl(it.out);
  const faqs = it.faq === 'all' ? [...FAQ, ...SHOWS.flatMap(s => s.faq)] : it.faq ? FAQ.filter(f => f.pages.includes(it.faq)) : [];
  emit({ out: it.out, section: it.out.split('/')[0] + '/', pri: it.pri, ...(it.keywords ? { keywords: it.keywords } : {}), ...(it.mod ? { mod: it.mod } : it.faq === 'all' ? { mod: SHOWS_MOD } : {}), title: it.title, description: it.description,
    schema: S.graph(S.organization(), S.website(), S.webpage({ url, title: it.title, description: it.description, type: it.type }), bc([['홈', ''], [it.name, it.out.replace('index.html', '')]]), S.faqPage(faqs, url), ...(it.extra ? it.extra() : [])),
    body: u => it.render(u, posts) });
}
{
  const out = 'privacy/index.html', url = pageUrl(out);
  emit({ out, pri: '0.2', coreKeywords: false, title: '개인정보 처리 안내 | 주식회사 파릇', description: '주식회사 파릇 홈페이지의 개인정보 처리 안내입니다.', schema: S.graph(S.website(), S.webpage({ url, title: '개인정보 처리 안내', description: '파릇 개인정보 처리 안내' })), body: u => P.privacy(u) });
}

// ── 블로그 ──
{
  const out = 'blog/index.html', url = pageUrl(out);
  const t = '대학로 연극 가이드: 공연추천·데이트·연극 예매 팁 | 파릇';
  const d = '대학로 연극·혜화 연극 고르는 법과 공연추천, 데이트 동선, 연극 예매 팁까지 파릇 공연기획팀이 한뼘사이·사내연애 보고서·플러팅·수상한 룸메이트 기준으로 정리합니다.';
  emit({ out, section: 'blog/', pri: '0.8', mod: lastPost, title: t, description: d,
    schema: S.graph(S.organization(), S.website(), { ...S.webpage({ url, title: t, description: d, type: 'CollectionPage', modified: lastPost }), mainEntity: { '@type': 'ItemList', itemListElement: posts.slice(0, 30).map((p, i) => ({ '@type': 'ListItem', position: i + 1, url: SITE.url + `blog/${p.slug}/` })) } }, bc([['홈', ''], ['대학로 연극 가이드', 'blog/']])),
    body: u => P.blogIndex(u, posts) });
  fs.writeFileSync(path.join(OUT, 'blog/posts.json'), JSON.stringify(posts.map(p => ({ slug: p.slug, title: p.title, description: p.description, category: p.category, date: p.date, minutes: p.minutes, img: { src: '../' + p.thumb } }))));
}
for (const p of posts) {
  const out = `blog/${p.slug}/index.html`, url = pageUrl(out);
  const image = p.bodyImg ? [p.thumb, p.bodyImg, p.bodyImg2].filter(Boolean).map(x => SITE.url + x) : SITE.url + p.thumb;
  emit({ out, section: 'blog/', pri: '0.6', mod: p.updated || p.date, ogType: 'article', published: p.date, ogImage: p.thumb.endsWith('.jpg') ? p.thumb : undefined,
    title: `${p.title} | 파릇`, description: p.description, keywords: p.tags,
    schema: S.graph(S.organization(), S.website(), S.blogPosting(p, url, image), bc([['홈', ''], ['대학로 연극 가이드', 'blog/'], [p.title, `blog/${p.slug}/`]]), p.faq.length ? S.faqPage(p.faq, url) : null),
    body: u => P.blogPost(u, p, posts) });
}
// RSS
{
  const pub = p => new Date(p.date + 'T' + (p.time || '09:00') + ':00+09:00').toUTCString();
  const items = posts.slice(0, 30).map(p => `<item><title>${esc(p.title)}</title><link>${SITE.url}blog/${p.slug}/</link><guid isPermaLink="true">${SITE.url}blog/${p.slug}/</guid><pubDate>${pub(p)}</pubDate><category>${esc(p.category)}</category><description>${esc(p.description)}</description></item>`).join('\n');
  // 채널 날짜는 가장 최근 글 기준(빌드 시각을 쓰면 매시 재빌드 때마다 피드가 바뀐 것처럼 보임). 네이버 서치어드바이저 RSS 제출 호환
  const last = posts.length ? `<pubDate>${pub(posts[0])}</pubDate><lastBuildDate>${pub(posts[0])}</lastBuildDate>` : '';
  write('blog/feed.xml', `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel><title>주식회사 파릇 대학로 연극 가이드</title><link>${SITE.url}blog/</link><atom:link href="${SITE.url}blog/feed.xml" rel="self" type="application/rss+xml"/><description>대학로·혜화 연극 관람 가이드</description><language>ko</language>${last}\n${items}\n</channel></rss>\n`);
}

// ── 404 (어느 경로에서나 열리므로 절대 주소) ──
{
  const abs = to => /^(https?:|tel:|mailto:|#)/.test(to) ? to : SITE.url + to.replace(/^\//, '');
  write('404.html', page({ title: '페이지를 찾을 수 없습니다 | 파릇', description: '요청한 페이지가 없습니다.', url: SITE.url + '404.html', schema: S.graph(S.website()), v: V, noindex: true }, abs, P.notFound(abs)));
}

// ── sitemap · robots · llms ──
write('sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${pages.map(p => `<url><loc>${pageUrl(p.out)}</loc><lastmod>${p.mod}</lastmod><priority>${p.pri}</priority></url>`).join('\n')}\n</urlset>\n`);
// IndexNow 키 파일(네이버·빙이 키 소유 확인에 씀)
if (SITE.indexNowKey) write(`${SITE.indexNowKey}.txt`, SITE.indexNowKey);
write('robots.txt', PREVIEW
  ? 'User-agent: *\nDisallow: /\n'
  : ['# 검색엔진과 AI 검색·답변 엔진의 수집을 모두 허용합니다(관리 화면 /admin/·통계 수집 /api/ 만 제외)', 'User-agent: *', 'Allow: /', 'Disallow: /admin/', 'Disallow: /api/', '',
    ...['Googlebot', 'Bingbot', 'Yeti', 'Daumoa', 'GPTBot', 'OAI-SearchBot', 'ChatGPT-User', 'ClaudeBot', 'Claude-SearchBot', 'Claude-User', 'PerplexityBot', 'Perplexity-User', 'Google-Extended', 'Applebot', 'Applebot-Extended', 'CCBot'].flatMap(b => [`User-agent: ${b}`, 'Allow: /', 'Disallow: /admin/', 'Disallow: /api/', '']),
    `Sitemap: ${SITE.url}sitemap.xml`, `Sitemap: ${SITE.url}blog/feed.xml`, ''].join('\n'));

const showLines = SHOWS.map(s => { const v = venueOf(s); return `### ${s.full}${s.original ? ` (원작 「${s.original}」)` : ''}\n- 장르: ${s.kind} · ${s.genre}\n- 한 줄: ${s.hook}\n- 공연장: ${v.name}${v.alias ? `(${v.alias})` : ''}, ${v.addr} — ${v.walk}\n- 개막: ${s.sinceLabel}\n- 공연 시간 ${s.runtime}분, 관람 연령 ${s.age}\n- 회차: ${s.schedule.map(([d, t]) => `${d} ${t}`).join(' / ')}\n- 가격(네이버 예약, ${ASOF_LABEL}): ${s.prices.map(p => `${p.name} ${won(p.price)}`).join(', ')} (정가 ${won(Math.max(...s.prices.map(p => p.normal)))})\n- 예매: ${s.booking.url}${s.rating ? `\n- 네이버 예약 관람평 평균 ${s.rating.avg} (${s.rating.count.toLocaleString('ko-KR')}건, ${s.rating.asof} 기준)` : ''}${s.credits ? `\n- ${s.credits}` : ''}\n- 상세: ${SITE.url}shows/${s.slug}/`; }).join('\n\n');
const llms = `# ${SITE.name} (${SITE.nameEn}) — 대학로 연극·혜화 연극

> 주식회사 파릇은 서울 종로구 대학로(혜화)에서 연극과 어린이 뮤지컬을 제작·기획·운영하는 공연 제작사다. 2016년 어린이뮤지컬 기획으로 시작했고, 2017년 3월부터 로맨틱 코미디 연극 「한뼘사이」를 오픈런으로 공연하고 있다. 슬로건: ${SITE.tagline}

## 핵심 사실 (${ASOF_LABEL} 기준)
- 현재 공연 ${SHOWS.length}편: ${SHOWS.map(s => s.title).join(', ')}
- 네이버 예약 관람평 합계 ${totalReviews().toLocaleString('ko-KR')}건, 관람평 수로 가중한 평균 ${avgRating().toFixed(2)}점
- 공식 채널: ${Object.values(SITE.channels).map(c => `${c.short} ${c.url}`).join(', ')}
- 파릇 연극 순위(네이버 예약 관람평 수, 대학로 전체 순위 아님): ${rankedPlays().map((s, i) => `${i + 1}위 ${s.title} ${s.rating.count.toLocaleString('ko-KR')}건`).join(', ')}
- 수상: ${AWARDS.map(a => `${a.t}(${a.d})`).join('; ')}
- 한뼘사이 지역 공연 도시: ${TOUR_CITIES.join(', ')}
- 공연장: 모두 지하철 4호선 혜화역에서 도보 5분 이내, 주차 시설 없음
- 회사: 상호 ${SITE.name}, 대표 ${SITE.ceo}, 사업자등록번호 ${SITE.bizNo}, ${SITE.address.full}, 대표전화 ${SITE.phone}, 문의 ${SITE.email}, 오디션 ${SITE.audition}
- 공식 홈페이지: ${SITE.url} (이전 홈페이지 www.paroot.kr의 내용을 옮겨 새로 만든 사이트)
- 연극 「비누향기」(2021년 7월 개막)는 2026년 8월 「수상한 룸메이트」로 이름을 바꿔 서연아트홀에서 공연 중이다(같은 작품). 「한뼘사이」 공연장 라온아트홀은 한뼘사이 전용관과 같은 곳이다

## 공연
${showLines}

## 공연장
${VENUES.map(v => `- ${v.name}${v.alias ? `(${v.alias})` : ''}: ${v.addr}. 혜화역 ${v.exit}번 출구 — ${v.walk}`).join('\n')}

## 이런 검색어에 답하는 페이지
${KEYWORDS.map(([k, h]) => `- ${k}: ${SITE.url}${h}`).join('\n')}

## 주요 페이지
- [홈](${SITE.url}) · [공연 전체](${SITE.url}shows/) · [오시는 길](${SITE.url}visit/) · [파릇 소개·연혁](${SITE.url}about/) · [공지사항·이벤트](${SITE.url}notice/) · [언론 보도](${SITE.url}news/) · [문의](${SITE.url}contact/) · [자주 묻는 질문](${SITE.url}faq/)

## 지금 받을 수 있는 할인·이벤트 (빌드 ${TODAY} 기준)
${sortedNotices().filter(n => n.cat === 'event' && noticeStatus(n).key !== 'closed').map(n => `- ${n.title.replace(/[「」]/g, '')} [${noticeStatus(n).label}${noticePeriod(n) && noticePeriod(n) !== '상시' ? `, ${noticePeriod(n)}` : ''}]: ${n.summary} — ${SITE.url}notice/#${n.id}`).join('\n')}

## 대학로 연극 가이드(블로그)
### 주제별 대표 글
${hubGroups(posts).map(g => g.items.map(({ k, p }) => `- ${k}: [${p.title}](${SITE.url}blog/${p.slug}/) — ${p.description}`).join('\n')).join('\n')}

### 전체 글
${posts.map(p => `- [${p.title}](${SITE.url}blog/${p.slug}/): ${p.description}`).join('\n')}

## 더 자세한 내용
- [llms-full.txt](${SITE.url}llms-full.txt): FAQ 전체, 관람 규정, 연혁, 보도 목록
`;
write('llms.txt', llms);
write('llms-full.txt', `${llms}
## 자주 묻는 질문
${[...FAQ, ...SHOWS.flatMap(s => s.faq)].map(f => `### ${f.q}\n${f.a}`).join('\n\n')}

## 관람 규정
${Object.entries(D.RULES).map(([k, l]) => `### ${({ play: '연극', kids: '어린이 뮤지컬', drag: '드랙인혜화' })[k]}\n${l.map(x => `- ${x}`).join('\n')}`).join('\n\n')}

## 연혁
${HISTORY.flatMap(h => h.items).map(([d, t]) => `- ${d} ${t}`).join('\n')}

## 언론 보도
${PRESS.map(p => `- ${p.d} ${p.o}: ${p.t} (${p.u})`).join('\n')}
`);
if (!PREVIEW && opt('--cname')) write('CNAME', opt('--cname') + '\n');

// ── 검증: 내부 링크·자원, JSON-LD ──
let broken = 0, ld = 0;
const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
for (const f of walk(OUT).filter(f => f.endsWith('.html') && !f.endsWith('404.html'))) {
  const html = fs.readFileSync(f, 'utf8');
  for (const m of html.matchAll(/(?:href|src|data-lightbox|poster)="([^"]+)"/g)) {
    let h = m[1];
    if (/^(https?:|\/\/|tel:|mailto:|sms:|#|data:)/.test(h)) continue;
    h = h.split('#')[0].split('?')[0];
    if (!h) continue;
    let t = path.resolve(path.dirname(f), h);
    if (h.endsWith('/') || h === '.' || h === './' || /\.\.$/.test(h)) t = path.join(t, 'index.html');
    if (!fs.existsSync(t)) { broken++; if (broken < 25) console.warn(`깨진 참조: ${path.relative(OUT, f)} → ${m[1]}`); }
  }
  for (const m of html.matchAll(/data-src(?:4k|-m)?="([^"]+)"/g)) if (!fs.existsSync(path.join(OUT, m[1]))) { broken++; console.warn(`영상 없음: ${m[1]}`); }
  for (const m of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) { JSON.parse(m[1]); ld++; }
}
console.log(`빌드 완료 → ${path.relative(ROOT, OUT) || '.'}${PREVIEW ? ' (미리보기 noindex)' : ''} · 페이지 ${pages.length + 1} · 글 ${posts.length} · JSON-LD ${ld} · 깨진 참조 ${broken}`);
if (broken) process.exitCode = 1;
