/**
 * archlaw.js — 정적 파일만 읽어 답하는 조회 모듈. 브라우저와 Node 에서 같이 쓴다(의존성 없음, 빌드 없음).
 *
 * 데이터는 이 저장소의 data/ 아래에 있고, 원본 프로젝트가 내보낸 것을 그대로 둔 것이다(여기서 값을 고치지 않는다).
 * 묶음 머리는 data/v0/meta.json 이다: 출처·기준일, 주소 규칙(sets.scale.paths), 파일 목록(manifest).
 * 법적 효력이 없는 참고 자료다.
 *
 * 쓰는 법
 *   import { createClient } from "./assets/archlaw.js"
 *   const law = createClient()                       // 기본: 이 파일 옆의 ../data/v0/
 *   const r = await law.getScaleLimits({ sigungu: "11680", zone: "UQA122", siteArea: 500 })
 *
 * 흐름(함수 목록)
 *   createClient({ base, fetch })  → client
 *     client.load(rel)                         데이터 파일 하나를 읽는다(한 번 읽은 것은 다시 받지 않는다)
 *     client.meta()                            묶음 머리(meta.json)
 *     client.resolveSigungu(code)              시군구 코드(PNU·법정동 코드도) → { code, target, via, row }
 *     client.findZone(codeOrName)              용도지역 코드나 이름 → zones.json 의 줄
 *     client.getScaleLimits({ sigungu, zone, northZone, siteArea })
 *                                              건폐율·용적률 상한과 근거, 일조 높이 제한, (대지면적을 주면) 면적 상한
 *     client.listLaws({ q, tier })             법령 목록(laws.json). q 는 이름·약칭의 일부
 *     client.findLaw(idOrName)                 법령ID 나 이름(정식 이름·약칭·줄임말) → 목록의 한 줄
 *     client.getLaw(law, { full })             법령 하나의 머리와 조문 제목·별표 목록·부칙 건수(full 이면 파일 전체)
 *     client.getArticle(law, article)          조문 하나: 본문과 위임(delegations·delegated_from), 참조(refs·refs_in)
 *     client.getAttachment(law, number)        별표 하나의 글
 *     client.getAddenda(law)                   부칙
 *     client.listOrdinances({ q, kind, sido }) 조례 목록(ordins.json). kind = 건축 | 주차장 | 도시계획
 *     client.getOrdinance({ id } | { sigungu, kind }, article)
 *                                              조례 하나(조문과 별표 글). article 을 주면 그 조문만
 *     client.listTools()                       지금 답할 수 있는 도구 목록(wmcp/tools.json)
 *
 * 아직 하지 않는 것: 둘 이상의 용도지역에 걸친 대지의 셈(규칙 값은 scale/rules.json 의 span 에 있다),
 *                  본문 검색, 용도지역 건축제한을 읽는 함수(파일은 zoning.json 과 zoning/<ID>.json 에 있다).
 */

const DEFAULT_BASE = new URL("../data/v0/", import.meta.url)

/** 파일 하나를 JSON 으로 읽는다. file: 주소(Node 에서 저장소를 그대로 읽을 때)는 fs 로, 그 밖은 fetch 로 */
async function readJson(url, fetchImpl) {
    if (url.protocol === "file:") {
        const { readFile } = await import("node:fs/promises")
        return JSON.parse(await readFile(url, "utf8"))
    }
    const res = await fetchImpl(url)
    if (!res.ok) throw new Error(`${url.pathname} 을 받지 못했습니다(${res.status})`)
    return res.json()
}

export function createClient({ base = DEFAULT_BASE, fetch: fetchImpl = globalThis.fetch } = {}) {
    const root = new URL(base, DEFAULT_BASE)
    const cache = new Map()

    /** rel = 묶음 안의 경로("scale/zones.json"). 같은 파일은 한 번만 읽는다 */
    function load(rel) {
        if (!cache.has(rel)) cache.set(rel, readJson(new URL(rel, root), fetchImpl))
        return cache.get(rel)
    }

    const meta = () => load("meta.json")

    /** 규모검토 묶음의 주소 규칙(meta.json 의 sets.scale.paths) */
    async function scalePaths() {
        return (await meta()).sets.scale.paths
    }

    /** 시군구 코드로 조례를 찾는 순서(scale/sigungu.json 의 lookup): 표에 있음 → 일반구면 시 코드 → 광역 지자체의 구·군으로 본 추정 */
    async function resolveSigungu(code) {
        const table = (await load((await scalePaths()).sigungu)).codes
        const digits = String(code ?? "").replace(/\D/g, "")
        const sg = digits.slice(0, 5)
        const hit = (target, via) => ({ code: sg, target, via, row: target ? table[target] : null })
        if (digits.length < 5) return hit(null, null)
        if (sg in table) return hit(sg, "listed")
        const city = sg.slice(0, 4) + "0"
        if (sg[4] !== "0" && city in table) return hit(city, "general_gu")
        const metro = sg.slice(0, 2) + "000"
        if (sg.slice(2) !== "000" && table[metro]?.unlisted_fallback) return hit(metro, "metro_guess")
        return hit(null, null)
    }

    /** 용도지역 코드("UQA122")나 세분 이름("제2종일반주거지역", "2종일반주거지역") → zones.json 의 줄. 없으면 not_a_zone 줄 */
    async function findZone(codeOrName) {
        const zones = await load((await scalePaths()).zones)
        const raw = String(codeOrName ?? "").trim()
        const c = raw.toUpperCase()
        if (c in zones.codes) return zones.codes[c]
        if (c === zones.unzoned.code) return { ...zones.unzoned, kind: "unsubdivided", candidates: [], sunlight: false }
        const flat = raw.replace(/\s+/g, "")
        for (const row of Object.values(zones.codes)) {
            if (row.kind === "subdivided" && (flat === row.name || flat === row.name.replaceAll("제", ""))) return row
        }
        return { code: c, name: null, kind: "not_a_zone", apply: null, apply_code: null, candidates: [], basis: null, sunlight: false }
    }

    const hasKeys = o => o != null && Object.keys(o).length > 0

    /**
     * 규모검토(용도지역 하나): 시군구 코드 + 용도지역 코드 → 건폐율·용적률 상한과 근거, 일조 높이 제한.
     * 입력: sigungu = 시군구 코드 5자리(PNU 19자리도 된다), zone = 용도지역 코드나 세분 이름,
     *       northZone = 정북 방향 인접 대지의 용도지역(없으면 조건으로 남는다), siteArea = 대지면적(㎡, 대장 면적)
     * 읽는 파일: scale/sigungu.json → 그 줄의 ID 로 scale/ratio/<ID>.json(도시계획 조례), scale/sunlight/<ID>.json(건축 조례)
     * 출력: { status, via, region, zone, limits, candidates?, statute_only?, notes, sunlight, area? }
     *       status = ok | partial | no_value. 값마다 조례 조문 키와 근거의 한 줄이 붙는다.
     */
    async function getScaleLimits({ sigungu, zone, northZone = null, siteArea = null } = {}) {
        const paths = await scalePaths()
        const rules = await load(paths.rules)
        const z = await findZone(zone)
        const res = {
            status: "no_value", via: null, region: null,
            zone: { code: z.code, name: z.name, kind: z.kind, apply: z.apply },
            limits: {}, notes: [], sunlight: null,
        }
        const { code: sg, via, row } = await resolveSigungu(sigungu)
        const f = row?.ratio ? await load(paths.ratio.replace("{id}", row.ratio)) : null
        const s = row?.sunlight ? await load(paths.sunlight.replace("{id}", row.sunlight)) : null
        res.via = via
        let org = null
        if (row) {
            org = via === "metro_guess" && f ? f.ordinance.org : row.org
            if (f) res.region = { sigungu: sg, org, ordinance: f.ordinance }
        }
        if (["not_a_zone", "overlay", "unknown"].includes(z.kind)) return res
        if (f) {
            let e = f.zones[z.code]
            if (e === undefined) {
                // 용도지역 미지정: 적용할 용도지역의 값에 근거(법 제79조제1항)를 끼우고 상태는 partial
                const baseZone = f.zones[z.apply_code]
                e = { ...baseZone, status: hasKeys(baseZone.limits) ? "partial" : baseZone.status }
                if (hasKeys(baseZone.limits)) {
                    e.limits = Object.fromEntries(Object.entries(baseZone.limits).map(([k, v]) =>
                        [k, { ...v, basis: [...v.basis.slice(0, -1), z.basis, ...v.basis.slice(-1)] }]))
                }
            }
            res.status = e.status
            res.limits = e.limits ?? {}
            res.notes = e.notes ?? []
            for (const k of ["candidates", "statute_only"]) if (k in e) res[k] = e[k]
        }
        if (siteArea != null && hasKeys(res.limits)) res.area = areaLimits(res.limits, siteArea, rules.limits.area)

        // 일조 높이 제한(건축 조례). 적용 여부와 상태는 rules.json 의 sunlight 규칙을 따른다
        const sr = rules.sunlight
        const sun = { status: "no_value", applies: null, region: null, north_zone: null, bands: [], envelope: [], checks: [], conditions: [], notes: [] }
        res.sunlight = sun
        if (!z.sunlight) {
            Object.assign(sun, { status: "not_applicable", applies: false })
            return res
        }
        if (northZone) {
            const nz = await findZone(northZone)
            if (nz.apply || (nz.candidates && nz.candidates.length)) {
                sun.north_zone = { code: nz.code, name: nz.name, kind: nz.kind }
                if (!nz.sunlight) {
                    Object.assign(sun, { status: "not_applicable", applies: false })
                    if (sr.statute.exempt_key) sun.checks = [{ by: "exemption", result: "exempt", key: sr.statute.exempt_key }]
                    return res
                }
            }
        }
        sun.applies = true
        if (s == null) return res
        sun.region = { sigungu: sg, org, ordinance: s.ordinance }
        Object.assign(sun, {
            bands: s.bands, envelope: s.envelope, checks: s.checks, notes: s.notes,
            conditions: [...(sun.north_zone || !s.conditions.length ? [] : [sr.north_unknown_condition]), ...s.conditions],
        })
        const baseStatus = s.status_when_applicable
        sun.status = baseStatus === "ok" ? (sun.north_zone != null && z.kind === "subdivided" ? "ok" : "partial") : baseStatus
        return res
    }

    /** 대지면적 × 건폐율·용적률 → 최대 건축면적·최대 연면적(용적률 산정용). 자릿수는 rules.json 의 limits.area.round */
    function areaLimits(limits, siteArea, rule) {
        const p = 10 ** (rule?.round ?? 2)
        const of = name => (limits[name] ? Math.round(siteArea * limits[name].value / 100 * p) / p : null)
        return { site_area: siteArea, building_area_max: of("건폐율"), floor_area_max: of("용적률"), note: rule?.note ?? null }
    }

    // ---------------------------------------------------------------- 법령·조례의 본문(묶음 law · ordin)

    /** 이름을 견줄 때 띄어쓰기와 가운뎃점을 뺀다 */
    const flat = s => String(s ?? "").replace(/[\sㆍ·]/g, "")

    /** 묶음의 주소 규칙(meta.json 의 sets.<묶음>.paths). 묶음이 없는 판이면 알린다 */
    async function setPaths(set) {
        const paths = (await meta()).sets[set]?.paths
        if (!paths) throw new Error(`이 판에는 묶음 ${set} 이 없습니다`)
        return paths
    }

    /** 법령 목록. q = 이름·약칭·줄임말의 일부(없으면 전부), tier = 수집 층(0 바탕 법령 … 5 관계 법령) */
    async function listLaws({ q = null, tier = null } = {}) {
        const list = await load((await setPaths("law")).list)
        const key = flat(q)
        return list.items.filter(it => (tier == null || it.tier === Number(tier)) &&
            (!key || it.id === q || [it.name, it.abbr, ...it.aliases].some(n => flat(n).includes(key))))
    }

    /** 법령ID 나 이름(정식 이름·약칭·줄임말이 통째로 같을 때) → 목록의 한 줄 | null */
    async function findLaw(law) {
        const items = (await load((await setPaths("law")).list)).items
        const key = flat(law)
        if (!key) return null
        return items.find(it => it.id === law || key === flat(it.name) || (it.abbr && key === flat(it.abbr)) || it.aliases.some(a => flat(a) === key)) ?? null
    }

    /**
     * 법령 하나. 읽는 파일: laws.json → law/<법령ID>.json
     * 출력: 머리(id, name, kind, dept, ef_dt, upcoming …) + articles[{jo, number, title, part, chapter, section, deleted}] + byul[] + addenda{count, path}
     *       full 이면 파일 전체(조문의 글과 위임·참조, 용어 정의까지). 없는 법령이면 null
     */
    async function getLaw(law, { full = false } = {}) {
        const it = await findLaw(law)
        if (!it) return null
        const file = await load(it.path)
        if (full) return file
        const { articles, definitions, meta: _meta, ...head } = file
        return {
            ...head,
            articles: articles.map(({ jo, number, title, part, chapter, section, deleted }) => ({ jo, number, title, part, chapter, section, deleted })),
            definitions: definitions.length,
        }
    }

    /** "55", "8의2", "제8조의2", "000802" 를 견줄 꼴로 */
    function articleKey(article) {
        const key = flat(article)
        const m = /^(\d{1,4})(?:의(\d+))?$/.exec(key)
        return m && key.length < 6 ? `제${m[1]}조${m[2] ? "의" + m[2] : ""}` : key
    }

    /**
     * 조문 하나. article = "제55조" · "55" · "제8조의2" · 6자리 jo("005500")
     * 출력: { law{id, name, kind, ef_dt}, jo, number, title, chapter, text, delegations, delegated_from, refs, refs_in … } | null
     */
    async function getArticle(law, article) {
        const file = await getLaw(law, { full: true })
        if (!file) return null
        const key = articleKey(article)
        const a = file.articles.find(x => x.jo === key || flat(x.number) === key)
        return a ? { law: { id: file.id, name: file.name, kind: file.kind, ef_dt: file.ef_dt }, ...a } : null
    }

    /** 별표 하나의 글. number = "별표 1" · "1" · "별표 1의2". 읽는 파일: law/<ID>.json 의 byul[].path */
    async function getAttachment(law, number) {
        const file = await getLaw(law, { full: true })
        if (!file) return null
        const key = flat(number)
        const b = file.byul.find(x => flat(x.number) === key || x.no === key || flat(x.kind + x.no) === key)
        return b ? load(b.path) : null
    }

    /** 부칙. 출력: { law{id, name}, items[{ord, promul_dt, promul_no, title, text}] } | null */
    async function getAddenda(law) {
        const file = await getLaw(law, { full: true })
        return file ? load(file.addenda.path) : null
    }

    /** 조례 목록. q = 조례 이름·지자체 이름의 일부, kind = 건축 | 주차장 | 도시계획, sido = 시·도 이름 */
    async function listOrdinances({ q = null, kind = null, sido = null } = {}) {
        const list = await load((await setPaths("ordin")).list)
        const key = flat(q)
        return list.items.filter(it => (!kind || it.kind === kind) && (!sido || it.sido === sido) &&
            (!key || it.id === q || flat(it.name).includes(key) || flat(it.org).includes(key)))
    }

    /**
     * 조례 하나(조문과 별표 글). 고르는 법: { id } 자치법규ID, 또는 { sigungu, kind } 시군구 코드와 종류(도시계획 | 건축 —
     * scale/sigungu.json 이 그 시군구에 적용되는 조례의 ID 를 준다. 자치구는 광역 조례로 간다).
     * article 을 주면 그 조문만: { ordinance{id, name, org, kind, ef_dt}, number, title, text } | null
     */
    async function getOrdinance({ id = null, sigungu = null, kind = null } = {}, article = null) {
        if (id == null && sigungu != null) {
            const { row } = await resolveSigungu(sigungu)
            id = kind === "건축" ? row?.sunlight : kind === "도시계획" ? row?.ratio : null
        }
        if (id == null) return null
        const item = (await load((await setPaths("ordin")).list)).items.find(x => x.id === String(id))
        if (!item) return null
        const file = await load(item.path)
        if (article == null) return file
        const key = articleKey(article)
        const a = file.articles.find(x => !x.heading && flat(x.number) === key)
        return a ? { ordinance: { id: file.id, name: file.name, org: file.org, kind: file.kind, ef_dt: file.ef_dt }, ...a } : null
    }

    /** 지금 답할 수 있는 도구와, 주소만으로 받는 법(wmcp/tools.json) */
    function listTools() {
        return readJson(new URL("../../wmcp/tools.json", root), fetchImpl)
    }

    return {
        load, meta, resolveSigungu, findZone, getScaleLimits,
        listLaws, findLaw, getLaw, getArticle, getAttachment, getAddenda, listOrdinances, getOrdinance,
        listTools,
    }
}
