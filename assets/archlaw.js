/**
 * archlaw.js — 정적 파일만 읽어 답하는 조회 모듈. 브라우저와 Node 에서 같이 쓴다(의존성 없음, 빌드 없음).
 *
 * 데이터는 이 저장소의 data/ 아래에 있고, 원본 프로젝트가 내보낸 것을 그대로 둔 것이다(여기서 값을 고치지 않는다).
 * 묶음 머리는 data/v0/meta.json 이다: 출처·기준일, 주소 규칙(sets.scale.paths), 파일 목록의 주소(manifest → manifest.json).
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
 *     client.getParcelLimits({ parcel, siteArea, stripCommercial, northZone, sigungu })
 *                                              필지 하나: 둘 이상의 용도지역에 걸친 대지(가중평균 · 부분마다)와 원자료 충돌까지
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
 * 규모검토의 두 함수는 원본 프로젝트의 참조 구현(내보낸 파일만 읽는 조회)을 옮긴 것이고, 같은 입력에 같은 답을 낸다
 * (수의 반올림과 사람이 읽는 글까지). 그래서 반올림·글의 꼴을 파이썬과 맞추는 작은 도구가 아래에 있다.
 *
 * 아직 하지 않는 것: 필지 → 용도지역 계산(도형 겹치기. getParcelLimits 는 그 결과를 받아서 셈한다),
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

// ---------------------------------------------------------------- 참조 구현(파이썬)과 같은 수·글을 내기 위한 도구

const KINDS = ["건폐율", "용적률"]
const hasKeys = o => o != null && Object.keys(o).length > 0

/** 파이썬의 공백(str.strip · 정규식 \s)과 같은 글자들. 자바스크립트의 trim · \s 와 몇 글자가 다르다 */
const WS = "\\t-\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000"
const WS_EDGE = new RegExp(`^[${WS}]+|[${WS}]+$`, "g"), WS_ALL = new RegExp(`[${WS}]+`, "g")
const strip = s => s.replace(WS_EDGE, "")

/** 글에서 숫자만 남겨 글자(코드 포인트)의 목록으로. 파이썬의 \D 처럼 유니코드 숫자(Nd)는 남긴다 */
const digitsOf = v => [...String(v || "").replace(/\P{Nd}/gu, "")]

/** 글에 끼울 값. 없는 값은 파이썬처럼 "None" 으로 찍힌다(참조 구현과 글을 같게 두려는 것) */
const str = v => (v == null ? "None" : String(v))

/** 코드 포인트 순서로 견준다(파이썬의 sorted 와 같은 차례) */
function byCodePoint(a, b) {
    const x = [...String(a)], y = [...String(b)]
    for (let i = 0; i < x.length && i < y.length; i++) {
        const d = x[i].codePointAt(0) - y[i].codePointAt(0)
        if (d) return d
    }
    return x.length - y.length
}

/**
 * 파이썬의 round(x, nd) 와 같은 반올림. 이진 부동소수의 정확한 값에서 가까운 쪽으로 가고, 정확히 중간이면 짝수 쪽이다.
 * toFixed 도 정확한 값으로 고르지만 중간이면 0 에서 먼 쪽이라(0.125 → "0.13", 파이썬은 0.12) 그때만 따로 본다.
 * Math.round(x * 100) / 100 은 곱셈에서 한 번 더 어긋날 수 있어 쓰지 않는다(1.115 → 1.12, 파이썬은 1.11).
 */
function pyRound(x, nd = 2) {
    const exact = x.toFixed(nd + 40)                       // 이 크기의 수에서는 정확한 십진 전개가 다 들어간다
    const cut = exact.length - 40                          // 소수 nd 자리 다음 글자의 자리
    const tie = exact[cut] === "5" && /^0*$/.test(exact.slice(cut + 1))
    const last = exact[cut - 1] === "." ? exact[cut - 2] : exact[cut - 1]
    return Number(tie && Number(last) % 2 === 0 ? exact.slice(0, cut) : x.toFixed(nd))
}

/** 파이썬의 %g(유효숫자 6자리, 끝의 0 은 뗀다)와 같은 글: 200 → "200", 333.33 → "333.33". 정확히 중간이면 짝수 쪽 */
function fmtG(x) {
    x = Number(x)
    if (Number.isNaN(x)) return "nan"
    if (!Number.isFinite(x)) return x > 0 ? "inf" : "-inf"
    if (x === 0) return Object.is(x, -0) ? "-0" : "0"
    const exact = x.toExponential(60), dot = exact.indexOf("."), at = exact.indexOf("e")
    const all = exact.slice(0, at).replace(/[-.]/g, "")
    const tieDown = all[6] === "5" && /^0*$/.test(all.slice(7)) && Number(all[5]) % 2 === 0
    const [m, e] = (tieDown ? exact.slice(0, dot + 6) + exact.slice(at) : x.toExponential(5)).split("e")
    const exp = Number(e), sign = m.startsWith("-") ? "-" : "", d = m.replace(/[-.]/g, "")
    const trim0 = t => t.replace(/0+$/, "").replace(/\.$/, "")
    if (exp < -4 || exp >= 6) return sign + trim0(d[0] + "." + d.slice(1)) + "e" + (exp < 0 ? "-" : "+") + String(Math.abs(exp)).padStart(2, "0")
    if (exp >= 0) return sign + trim0(d.slice(0, exp + 1) + "." + d.slice(exp + 1))
    return sign + trim0("0." + "0".repeat(-exp - 1) + d)
}

/** 용도지역 코드("UQA122")나 세분 이름("제2종일반주거지역", "2종일반주거지역") → zones.json 의 줄. 없으면 not_a_zone 줄 */
function zoneRow(zones, codeOrName) {
    const raw = strip(String(codeOrName || ""))
    const c = raw.toUpperCase()
    if (Object.hasOwn(zones.codes, c)) return zones.codes[c]
    if (c === zones.unzoned.code) return { ...zones.unzoned, kind: "unsubdivided", candidates: [], sunlight: false }
    const flat = raw.replace(WS_ALL, "")
    for (const row of Object.values(zones.codes)) {
        if (row.kind === "subdivided" && (flat === row.name || flat === row.name.replaceAll("제", ""))) return row
    }
    return { code: c, name: null, kind: "not_a_zone", apply: null, apply_code: null, candidates: [], basis: null, sunlight: false }
}

/**
 * 일조 높이 제한의 적용 여부와 상태(scale/rules.json 의 sunlight 규칙).
 * 입력: z = zones.json 의 줄(대지의 용도지역), sg = 시군구 코드 5자리, org = 지자체 이름, s = 일조 파일(scale/sunlight/<ID>.json) | null,
 *       northZone = 정북 방향 인접 대지의 용도지역 | null
 * 출력: { status, applies, region, north_zone, bands, envelope, checks, conditions, notes }
 */
function sunlightOf(zones, rules, z, sg, org, s, northZone) {
    const sr = rules.sunlight
    const sun = { status: "no_value", applies: null, region: null, north_zone: null, bands: [], envelope: [], checks: [], conditions: [], notes: [] }
    // 값을 찾을 용도지역이 없는 코드(상위 윤곽·뜻 모르는 코드·용도지역이 아닌 코드)
    if (!(z.apply || z.candidates?.length)) return Object.assign(sun, { status: "not_applicable" })
    if (!z.sunlight) return Object.assign(sun, { status: "not_applicable", applies: false })
    if (northZone) {
        const nz = zoneRow(zones, northZone)
        if (nz.apply || nz.candidates?.length) {
            sun.north_zone = { code: nz.code, name: nz.name, kind: nz.kind }
            if (!nz.sunlight) {
                Object.assign(sun, { status: "not_applicable", applies: false })
                if (sr.statute.exempt_key) sun.checks = [{ by: "exemption", result: "exempt", key: sr.statute.exempt_key }]
                return sun
            }
        }
    }
    sun.applies = true
    if (s == null) return sun
    sun.region = { sigungu: sg, org, ordinance: s.ordinance }
    Object.assign(sun, {
        bands: s.bands, envelope: s.envelope, checks: s.checks, notes: [...s.notes],
        conditions: [...(sun.north_zone || !s.conditions.length ? [] : [sr.north_unknown_condition]), ...s.conditions],
    })
    const baseStatus = s.status_when_applicable
    sun.status = baseStatus === "ok" ? (sun.north_zone != null && z.kind === "subdivided" ? "ok" : "partial") : baseStatus
    return sun
}

/** 대지면적 × 건폐율·용적률 ÷ 100 → 최대 건축면적·최대 연면적(용적률 산정용). 소수 nd 자리(rules.json 의 limits.area.round) */
function areaOf(siteArea, limits, nd = 2) {
    const of = kind => (limits[kind]?.value != null ? pyRound(siteArea * limits[kind].value / 100, nd) : null)
    return { site_area: siteArea, building_area_max: of("건폐율"), floor_area_max: of("용적률") }
}

/**
 * 걸친 대지의 적용 방식과 값: 걸침 판정에 든 부분들로 대지 전체의 값을 정한다(scale/rules.json 의 span.decide 를 위에서부터).
 * 입력: parts = [{ code, name, share, zone{apply}, limits, status }…](넓은 순), siteArea = 대지면적(㎡) | null, rule = rules.json 의 span,
 *       applyCode(부분) = 그 부분에 적용하는 용도지역의 코드 | null, stripCommercial = 걸친 상업지역이 띠 모양인가(true · false · null)
 * 출력: { span, limits, perPart, area, status, notes } — 부분마다 area(㎡)를 채운다
 *   single       부분이 하나: 그 용도지역의 값
 *   undetermined 값이 없는 부분이 있거나 대지면적을 모른다: 대지 전체의 값을 내지 않는다
 *   each         녹지지역에 걸치거나, 가장 작은 부분이 기준 면적보다 크다: 부분마다 그 용도지역의 규정
 *   weighted     가장 작은 부분 ≤ 기준 면적: 건폐율·용적률의 면적 가중평균(국토계획법 제84조제1항)
 */
function spanDecide(parts, siteArea, rule, applyCode, stripCommercial) {
    const notes = []
    const total = parts.reduce((a, p) => a + p.share, 0) || 1.0
    for (const p of parts) p.area = siteArea ? pyRound(p.share / total * siteArea, 2) : null
    const brief = w => ({ code: w.code, name: w.name, share: w.share, area: w.area })
    if (parts.length === 1) {
        const w = parts[0]
        const area = siteArea && hasKeys(w.limits) ? { ...areaOf(siteArea, w.limits), note: "대지면적 × 상한" } : null
        return { span: { mode: "single", dominant: brief(w), reason: "용도지역 하나" }, limits: w.limits, perPart: [], area, status: w.status, notes }
    }
    // 가장 작은 부분과 가장 넓은 부분: 비율이 같으면 앞선 것
    let smallest = parts[0], largest = parts[0]
    for (const w of parts) {
        if (w.share < smallest.share) smallest = w
        if (w.share > largest.share) largest = w
    }
    const span = {
        mode: "undetermined", threshold: rule.threshold_m2, threshold_src: rule.threshold_src, smallest: brief(smallest), dominant: brief(largest),
        keys: [], reason: "",
    }
    const none = { span, limits: {}, perPart: [], area: null, status: "no_value", notes }
    const lacking = parts.filter(w => !KINDS.every(k => Object.hasOwn(w.limits, k)))
    if (lacking.length) {
        span.reason = "값을 내지 못한 부분이 있어 대지 전체의 값을 정하지 못했다: " + lacking.map(w => strip(`${w.code} ${w.name || ""}`)).join(", ")
        return none
    }
    if (!siteArea) {
        span.reason = "대지면적(㎡)을 몰라 가장 작은 부분의 면적을 기준 면적과 견주지 못했다"
        return none
    }
    const codes = parts.map(applyCode)
    const commercial = codes.some(c => rule.commercial_zone_codes.includes(c))
    const thr = stripCommercial && commercial ? rule.threshold_strip_commercial_m2 : rule.threshold_m2
    span.threshold = thr
    const green = codes.some(c => rule.green_zone_codes.includes(c))
    const small = span.smallest.area, smallOk = small <= thr
    let status = parts.every(w => w.status === "ok") ? "ok" : "partial"
    const k = rule.keys
    if (green && !(rule.green_zone_codes.includes(applyCode(smallest)) && smallOk)) {
        Object.assign(span, {
            mode: "each", keys: [k.law3, k.decree].filter(Boolean),
            reason: `녹지지역에 걸친다(가장 작은 부분 ${fmtG(small)}㎡ ${str(smallest.name)}): 부분마다 그 용도지역의 규정을 적용한다(법 제84조제3항)`,
        })
    } else if (smallOk) {
        Object.assign(span, {
            mode: "weighted", keys: [k.law1, k.decree].filter(Boolean),
            reason: `가장 작은 부분 ${fmtG(small)}㎡ ≤ ${fmtG(thr)}㎡: 건폐율·용적률은 면적 가중평균, 그 밖의 건축 제한은 가장 넓은 부분(${str(largest.name)})의 규정(법 제84조제1항)`,
        })
    } else {
        Object.assign(span, {
            mode: "each", keys: [k.law1, k.decree].filter(Boolean),
            reason: `가장 작은 부분 ${fmtG(small)}㎡ > ${fmtG(thr)}㎡: 법 제84조제1항의 가중평균 대상이 아니다. 부분마다 그 용도지역의 규정을 적용한다(제1항의 반대해석 — 법에 이 경우를 적은 문장은 없다)`,
        })
    }
    // 띠 모양인지 모르는 상업지역: 가장 작은 부분이 두 기준 면적 사이면 판정이 갈릴 수 있다
    if (stripCommercial == null && commercial && rule.threshold_m2 < small && small <= rule.threshold_strip_commercial_m2) {
        status = "partial"
        const [a, b] = [fmtG(rule.threshold_m2), fmtG(rule.threshold_strip_commercial_m2)]
        notes.push(`상업지역에 걸치고 가장 작은 부분이 ${a}㎡ 와 ${b}㎡ 사이다. 그 상업지역이 도로변에 띠 모양으로 지정된 것이면 기준이 ${b}㎡ 라 가중평균이 된다(영 제94조 단서). 레이어로는 알 수 없어 ${a}㎡ 로 판정했다`)
    }
    if (span.mode === "weighted") {
        const limits = {}
        KINDS.forEach((kind, i) => {
            const terms = parts.map(w => ({
                code: w.code, name: w.name, area: w.area, value: w.limits[kind].value,
                ordinance_key: w.limits[kind].ordinance_key, checks: w.limits[kind].checks,
            }))
            const value = pyRound(terms.reduce((a, x) => a + x.area * x.value, 0) / terms.reduce((a, x) => a + x.area, 0), 2)
            const basis = [...(k.law1 ? [`${k.law1.label}제${i + 1}호`] : []), ...(k.decree ? [k.decree.label] : []), ...terms.map(x => x.ordinance_key.label)]
            limits[kind] = {
                value, unit: "%", how: "weighted", formula: "(f1x1 + f2x2 + … + fnxn) / 전체 대지 면적", terms,
                conditions: [...new Set(parts.flatMap(w => w.limits[kind].conditions))].sort(byCodePoint), basis,
            }
        })
        return { span, limits, perPart: [], area: { ...areaOf(siteArea, limits), note: "대지면적 × 가중평균한 상한" }, status, notes }
    }
    const perPart = parts.map(w => ({
        code: w.code, name: w.name, area: w.area, 건폐율: w.limits["건폐율"].value, 용적률: w.limits["용적률"].value,
        building_area_max: pyRound(w.area * w.limits["건폐율"].value / 100, 2),
        floor_area_max: pyRound(w.area * w.limits["용적률"].value / 100, 2),
    }))
    const area = {
        site_area: siteArea,
        building_area_max: pyRound(perPart.reduce((a, x) => a + x.building_area_max, 0), 2),
        floor_area_max: pyRound(perPart.reduce((a, x) => a + x.floor_area_max, 0), 2),
        note: "부분마다 따로 적용한 값의 합이다. 한 부분의 몫을 다른 부분에 옮겨 지을 수 없다",
    }
    return { span, limits: {}, perPart, area, status, notes }
}

/**
 * 원자료 충돌인 필지에서 "충돌 쌍마다 어느 한쪽이 유효하다" 고 볼 때의 결과들.
 * 진 쪽 코드의 비율에서 겹친 비율을 빼고(소수 6자리) 다시 셈한다. 코드가 둘인 쌍이 1–3개일 때만 낸다.
 * 출력: [{ assume_valid[…], reduced[…], span{mode, reason}, values{건폐율, 용적률}, per_part, area, status }…]
 */
function spanAlternatives(parts, conflicts, siteArea, rule, applyCode, stripCommercial) {
    const pairs = conflicts.filter(c => (c.codes || []).length === 2)
    if (!pairs.length || pairs.length > 3) return []
    // 쌍마다 이기는 쪽을 고르는 모든 조합: 쌍의 순서대로, 쌍 안에서는 codes 의 순서대로(앞의 쌍이 가장 느리게 바뀐다)
    let combos = [[]]
    for (const c of pairs) combos = combos.flatMap(w => c.codes.map(x => [...w, x]))
    const out = [], seen = new Set()
    for (const winners of combos) {
        const share = new Map(parts.map(p => [p.code, p.share]))
        const reduced = pairs.map((c, i) => {
            const lose = c.codes.find(x => x !== winners[i])
            if (share.has(lose)) share.set(lose, share.get(lose) - (c.share || 0))
            return lose ?? null
        })
        const kept = parts.filter(p => share.get(p.code) >= rule.min_share).map(p => ({ ...p, share: pyRound(share.get(p.code), 6) }))
        // 남은 부분의 코드·비율이 앞선 조합과 같으면 건너뛴다
        const sig = JSON.stringify(kept.map(p => [p.code, p.share]).sort((a, b) => byCodePoint(a[0], b[0]) || a[1] - b[1]))
        if (!kept.length || seen.has(sig)) continue
        seen.add(sig)
        const d = spanDecide(kept, siteArea, rule, applyCode, stripCommercial)
        out.push({
            assume_valid: winners, reduced, span: { mode: d.span.mode, reason: d.span.reason },
            values: Object.fromEntries(Object.entries(d.limits).map(([kind, v]) => [kind, v.value])), per_part: d.perPart, area: d.area, status: d.status,
        })
    }
    return out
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
        const digits = digitsOf(code)
        const sg = digits.slice(0, 5).join("")
        const hit = (target, via) => ({ code: sg, target, via, row: target ? table[target] : null })
        if (digits.length < 5) return hit(null, null)
        if (Object.hasOwn(table, sg)) return hit(sg, "listed")
        const city = digits.slice(0, 4).join("") + "0"
        if (digits[4] !== "0" && Object.hasOwn(table, city)) return hit(city, "general_gu")
        const metro = digits.slice(0, 2).join("") + "000"
        if (digits.slice(2, 5).join("") !== "000" && Object.hasOwn(table, metro) && table[metro].unlisted_fallback) return hit(metro, "metro_guess")
        return hit(null, null)
    }

    /** 용도지역 코드("UQA122")나 세분 이름("제2종일반주거지역", "2종일반주거지역") → zones.json 의 줄. 없으면 not_a_zone 줄 */
    async function findZone(codeOrName) {
        return zoneRow(await load((await scalePaths()).zones), codeOrName)
    }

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
        const [zones, rules] = [await load(paths.zones), await load(paths.rules)]
        const z = zoneRow(zones, zone)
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
        if (siteArea != null && hasKeys(res.limits)) res.area = { ...areaOf(siteArea, res.limits, rules.limits.area?.round ?? 2), note: rules.limits.area?.note ?? null }
        // 일조 높이 제한(건축 조례). 적용 여부와 상태는 rules.json 의 sunlight 규칙을 따른다
        res.sunlight = sunlightOf(zones, rules, z, sg, org, s, northZone)
        return res
    }

    /**
     * 규모검토(필지 하나): 필지를 덮는 용도지역 조각들 → 건폐율·용적률 상한. 둘 이상의 용도지역에 걸친 대지(국토계획법 제84조)와 원자료 충돌까지.
     * 규칙 값(1% 미만 조각, 기준 면적 330·660㎡, 녹지·상업지역의 코드, 조문 키)은 scale/rules.json 의 span 에서 읽는다.
     * 입력: parcel = 필지 → 용도지역 계산의 결과: { zones[{ code, share, area_m2?, overlay?, name?, sources?[{ sgg, area_m2 }] }], conflict?, conflicts?[{ codes[2], share, area_m2? }],
     *                covered_share?, uncovered_m2?, parcel_area_m2?, pnu?, pnu_sgg?, error? } — share 는 필지에서 차지하는 비율(0–1)
     *       siteArea = 대장 면적(㎡. 없으면 parcel_area_m2 로 셈하고 그 사실을 적는다),
     *       stripCommercial = 걸친 상업지역이 도로변에 띠 모양으로 지정된 것인가(true · false · 모름 null — 영 제94조 단서의 660㎡),
     *       northZone = 정북 방향 인접 대지의 용도지역, sigungu = 조례를 찾을 시군구 코드(없으면 가장 넓은 용도지역 근거의 코드 → PNU 앞 5자리)
     * 읽는 파일: scale/sigungu.json · zones.json · rules.json → scale/ratio/<ID>.json, scale/sunlight/<ID>.json
     * 출력: { status: ok | partial | conflict | no_value | error, input{…}, region{ sigungu, sigungu_from, org, ordinance } | null,
     *         parts[{ code, name, share, area, area_m2, overlay, zone, limits, status, notes, candidates?, statute_only? }], minor_parts[…],
     *         span{ mode: single | weighted | each | conflict | undetermined, threshold, threshold_src, smallest, dominant, keys, reason },
     *         limits{…}, per_part[…], area{…} | null, conflicts[…], alternatives[…], sunlight{…} | null, notes[…] }
     */
    async function getParcelLimits({ parcel = null, siteArea = null, stripCommercial = null, northZone = null, sigungu = null } = {}) {
        const paths = await scalePaths()
        const [zones, rules] = [await load(paths.zones), await load(paths.rules)]
        const rule = rules.span, minShare = rule.min_share
        const nameCode = new Map(Object.entries(zones.codes).filter(([, r]) => r.kind === "subdivided").map(([c, r]) => [r.name, c]))
        const applyCode = w => nameCode.get(w.zone.apply) ?? null
        const p = parcel || {}
        const res = {
            status: "no_value",
            input: { sigungu: sigungu ?? null, site_area: siteArea ?? null, area_basis: null, strip_commercial: stripCommercial ?? null, min_share: minShare },
            region: null, parts: [], minor_parts: [], span: null, limits: {}, per_part: [], area: null, conflicts: [], alternatives: [], sunlight: null, notes: [],
        }
        if (p.error) {
            res.status = "error"
            res.notes.push(`필지 → 용도지역 단계의 오류: ${p.error}`)
            return res
        }
        // 1) 조례를 찾을 시군구: 입력 → 가장 넓은 용도지역 근거의 시군구 코드(먼저 나온 것이 이긴다) → PNU 앞 5자리
        const pnuSgg = p.pnu_sgg ? String(p.pnu_sgg) : digitsOf(p.pnu).slice(0, 5).join("")
        let [sg, sgFrom] = sigungu ? [String(sigungu), "input"] : [null, null]
        if (sg == null) {
            let best = null
            for (const z of p.zones || []) for (const src of z.sources || []) {
                if (src.sgg && (best == null || (src.area_m2 || 0) > best[0])) best = [src.area_m2 || 0, String(src.sgg)]
            }
            if (best) [sg, sgFrom] = [best[1], "zone_source"]
            else if ([...pnuSgg].length === 5) [sg, sgFrom] = [pnuSgg, "pnu"]
        }
        if (sg == null) {
            res.notes.push("시군구 코드를 알 수 없다(zones[].sources[].sgg 도, pnu 도 없다)")
            return res
        }
        const { code: sg5, via, row } = await resolveSigungu(sg)
        const f = row?.ratio ? await load(paths.ratio.replace("{id}", row.ratio)) : null
        const s = row?.sunlight ? await load(paths.sunlight.replace("{id}", row.sunlight)) : null
        const org = row ? (via === "metro_guess" && f ? f.ordinance.org : row.org) : null
        if (f) res.region = { sigungu: sg, sigungu_from: sgFrom, org, ordinance: f.ordinance }
        res.notes.push(...(row?.notes ?? []))
        // 2) 부분: 필지의 min_share 이상인 용도지역 조각마다 그 조례의 값(getScaleLimits). 조각이 없는 부분은 UNZONED
        const zs = (p.zones || []).filter(z => z.code).map(z => ({ ...z }))
        const cov = p.covered_share
        if (cov != null && 1 - cov >= minShare) zs.push({ code: zones.unzoned.code, share: pyRound(1 - cov, 6), area_m2: p.uncovered_m2 ?? null, overlay: false })
        zs.sort((a, b) => (b.share || 0) - (a.share || 0))
        for (const z of zs) {
            const part = { code: z.code, name: z.name ?? null, share: z.share || 0, area_m2: z.area_m2 ?? null, overlay: Boolean(z.overlay) }
            if (part.share < minShare) {
                res.minor_parts.push(part)
                continue
            }
            const r = await getScaleLimits({ sigungu: sg, zone: z.code })
            Object.assign(part, { name: r.zone.name || part.name, zone: r.zone, limits: r.limits, status: r.status, notes: r.notes })
            for (const extra of ["candidates", "statute_only"]) if (extra in r) part[extra] = r[extra]
            res.parts.push(part)
        }
        if (!res.parts.length) {
            res.notes.push("걸침 판정에 들 용도지역 조각이 없다(zones 가 비었거나 모두 min_share 미만)")
            return res
        }
        const bigMinor = res.minor_parts.filter(m => (m.area_m2 || 0) >= rule.minor_alert_m2)
        if (res.minor_parts.length) {
            res.notes.push(`필지의 ${pyRound(minShare * 100, 0)}% 미만인 조각 ${res.minor_parts.length}개는 경계 어긋남으로 보고 판정에서 뺐다(minor_parts)`
                + (bigMinor.length ? `. 그 가운데 ${fmtG(rule.minor_alert_m2)}㎡ 이상인 것이 ${bigMinor.length}개 있다 — 실제 걸침일 수 있으니 토지이용계획으로 확인한다` : ""))
        }
        // 3) 대지면적: 대장 면적(입력)이 먼저, 없으면 도형 면적
        const geom = p.parcel_area_m2
        const area = siteArea ? Number(siteArea) : geom ? Number(geom) : null
        res.input.area_basis = siteArea ? "대장 면적(입력)" : geom ? "도형 면적(parcel_area_m2 — 대장 면적이 아니다)" : null
        // 4) 원자료 충돌: 값을 하나로 정하지 않는다. 부분의 면적은 비율 × 대지면적(비율의 합으로 나누지 않는다)
        if (p.conflict) {
            const names = new Map([...res.parts, ...res.minor_parts].map(x => [x.code, x.name]))
            res.status = "conflict"
            res.conflicts = (p.conflicts || []).map(c => ({
                codes: c.codes ?? null, names: (c.codes || []).map(x => names.get(x) ?? null), share: c.share ?? null, area_m2: c.area_m2 ?? null,
            }))
            res.span = { mode: "conflict", reason: "서로 다른 세분 용도지역이 같은 자리를 함께 덮는 원자료 충돌이다. 어느 쪽이 유효한지 이 자료로는 정할 수 없다" }
            res.alternatives = spanAlternatives(res.parts, p.conflicts || [], area, rule, applyCode, stripCommercial)
            for (const part of res.parts) part.area = area ? pyRound(part.share * area, 2) : null
            res.notes.push("원자료 충돌: 값을 하나로 정하지 않았다. parts 는 코드마다의 조례 값, alternatives 는 충돌 쌍의 한쪽이 유효하다고 볼 때의 결과다. "
                + "토지이용계획(토지이음·토지이용계획확인서)으로 어느 용도지역인지 확인한 뒤 그 코드로 다시 부른다")
            return res
        }
        // 5) 적용 방식과 값. 뺀 조각 가운데 minor_alert_m2 이상인 것이 있으면 ok 를 partial 로 낮춘다
        const d = spanDecide(res.parts, area, rule, applyCode, stripCommercial)
        Object.assign(res, { span: d.span, limits: d.limits, per_part: d.perPart, area: area ? d.area : null, status: d.status })
        res.notes.push(...d.notes)
        if (bigMinor.length && d.status === "ok") res.status = "partial"
        if (!siteArea && res.parts.length > 1 && area) {
            res.notes.push(`대장 면적을 받지 않아 도형 면적으로 셈했다. 기준 면적(${fmtG(rule.threshold_m2)}㎡) 가까이면 대장 면적으로 다시 확인한다`)
        }
        // 6) 일조 높이 제한: 대지의 과반이 속한 용도지역의 규정(건축법 제54조제1항). 과반이 없거나 녹지지역에 걸치면 내지 않는다
        const total = res.parts.reduce((a, x) => a + x.share, 0)
        const major = res.parts.find(x => x.share / total > 0.5)
        const green = res.parts.some(x => rule.green_zone_codes.includes(applyCode(x)))
        if (major && (res.parts.length === 1 || !green)) {
            res.sunlight = sunlightOf(zones, rules, zoneRow(zones, major.code), sg5, org, s, northZone)
            if (res.parts.length > 1) {
                res.sunlight.notes.push(`걸친 대지라 대지의 과반이 속한 ${str(major.name)}의 규정으로 냈다(건축법 제54조제1항). 조례가 적용 방법을 따로 정했으면 그에 따른다`
                    + "(같은 조 제4항 — 그런 조례 조문은 보지 않았다)")
            }
        }
        return res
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
        load, meta, resolveSigungu, findZone, getScaleLimits, getParcelLimits,
        listLaws, findLaw, getLaw, getArticle, getAttachment, getAddenda, listOrdinances, getOrdinance,
        listTools,
    }
}
