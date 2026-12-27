/**
 * check.mjs — 이 저장소만으로 도는 점검. 데이터 파일이 목록(manifest)과 같은지, 조회 모듈이 정해 둔 사례에 같은 답을 내는지 본다.
 *
 * 실행: node tools/check.mjs        (끝값 0 = 통과, 1 = 실패)
 *
 * 흐름(함수 목록)
 *   checkManifest()   data/v0/manifest.json 의 목록과 실제 파일의 크기·sha256 을 견준다(목록 파일 자신은 meta.json 의 manifest 와)
 *   checkPublic()     커밋될 글 파일에 개인 경로·키로 보이는 글이 없는지 훑는다
 *   checkCases()      조회 모듈로 사례 몇 건을 물어 기대한 값과 견준다
 *   checkTools()      wmcp/tools.json 의 available 도구가 모듈에 있는지 본다
 */
import { createHash } from "node:crypto"
import { readFile, readdir, stat } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import { createClient } from "../assets/archlaw.js"

const ROOT = new URL("../", import.meta.url)
const DATA = new URL("data/v0/", ROOT)
const fails = []
const fail = msg => fails.push(msg)

/**
 * 목록의 파일마다 크기와 sha256 이 같은지. 목록에 없는 파일이 폴더에 있는지도 본다.
 * 목록은 manifest.json 의 files[{path, bytes, sha256}] 이고, meta.json 의 manifest{path, files, bytes, sha256} 가
 * 그 파일의 주소·줄 수·크기 합·sha256 을 적는다. meta.json 과 manifest.json 은 목록에 없다(묶음의 파일 수 = 목록 + 2)
 */
async function checkManifest() {
    const index = JSON.parse(await readFile(new URL("meta.json", DATA), "utf8"))
    const head = index.manifest
    const raw = await readFile(new URL(head.path, DATA)).catch(() => null)
    if (!raw) { fail(`manifest 파일이 없음: ${head.path}`); return { files: 0, meta: index, built_from: index.built_from } }
    if (createHash("sha256").update(raw).digest("hex") !== head.sha256) fail(`sha256 이 다름: ${head.path}(meta.json 의 manifest 와)`)
    const list = JSON.parse(raw.toString("utf8")).files
    if (list.length !== head.files) fail(`manifest 의 줄 수가 meta.json 과 다름: ${list.length} · ${head.files}`)
    if (list.reduce((a, m) => a + m.bytes, 0) !== head.bytes) fail("manifest 의 크기 합이 meta.json 과 다름")
    const listed = new Set(["meta.json", head.path])
    for (const m of list) {
        listed.add(m.path)
        const buf = await readFile(new URL(m.path, DATA)).catch(() => null)
        if (!buf) { fail(`manifest 에 있는데 파일이 없음: ${m.path}`); continue }
        if (buf.length !== m.bytes) fail(`크기가 다름: ${m.path}`)
        if (createHash("sha256").update(buf).digest("hex") !== m.sha256) fail(`sha256 이 다름: ${m.path}`)
    }
    const onDisk = await listFiles(DATA, "")
    for (const f of onDisk) if (!listed.has(f)) fail(`manifest 에 없는 파일: ${f}`)
    return { files: list.length + 2, meta: index, built_from: index.built_from }
}

/** 폴더 아래의 모든 파일을 묶음 기준 경로로 */
async function listFiles(dir, prefix) {
    const out = []
    for (const name of await readdir(dir)) {
        const url = new URL(name, dir)
        if ((await stat(url)).isDirectory()) out.push(...await listFiles(new URL(name + "/", dir), prefix + name + "/"))
        else out.push(prefix + name)
    }
    return out
}

/** 글 파일(코드·문서·도구 목록)에 개인 경로나 키로 보이는 것이 없는지. 데이터 파일은 내보낼 때 같은 검사를 거친다 */
async function checkPublic() {
    const bad = [/\/Users\/[A-Za-z0-9_-]+/, /~\/[A-Za-z]/, /[A-Za-z0-9_-]{24,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{20,}/, /(api[_-]?key|secret|token)\s*[:=]\s*["'][^"']{12,}/i]
    const files = []
    async function walk(dir) {
        for (const name of await readdir(dir)) {
            if (name.startsWith(".") || name === "data" || name === "node_modules" || name === "vendor") continue
            const url = new URL(name, dir)
            if ((await stat(url)).isDirectory()) await walk(new URL(name + "/", dir))
            else if (/\.(js|mjs|json|html|css|md|txt)$/.test(name) && name !== "CLAUDE.md") files.push(url)
        }
    }
    await walk(ROOT)
    for (const url of files) {
        const text = await readFile(url, "utf8")
        for (const re of bad) if (re.test(text)) fail(`공개하면 안 될 글로 보임(${re}): ${fileURLToPath(url)}`)
    }
    return files.length
}

/** 조회 모듈의 사례. 값은 원본 프로젝트의 평가 질문과 같은 것을 골랐다 */
async function checkCases() {
    const law = createClient()
    const cases = [
        { ask: { sigungu: "11680", zone: "UQA122", siteArea: 500 }, want: r => r.status === "ok" && r.limits["건폐율"].value === 60 && r.limits["용적률"].value === 200 && r.area.building_area_max === 300 && r.area.floor_area_max === 1000 },
        { ask: { sigungu: "11680", zone: "제2종일반주거지역" }, want: r => r.zone.code === "UQA122" && r.limits["건폐율"].ordinance_key.article === "제44조" },
        { ask: { sigungu: "1168010100101230004", zone: "UQA122" }, want: r => r.region.sigungu === "11680" && r.via === "listed" },
        { ask: { sigungu: "41111", zone: "UQA122" }, want: r => r.via === "general_gu" && r.region != null },
        { ask: { sigungu: "11680", zone: "UQA120" }, want: r => r.status === "no_value" && "UQA122" in r.candidates },
        { ask: { sigungu: "11680", zone: "UQA122", northZone: "UQA122" }, want: r => r.sunlight.applies === true && r.sunlight.status === "ok" && r.sunlight.envelope.length > 0 },
        { ask: { sigungu: "11680", zone: "UQA122", northZone: "UQA210" }, want: r => r.sunlight.status === "not_applicable" },
        { ask: { sigungu: "11680", zone: "UQA210" }, want: r => r.sunlight.status === "not_applicable" && r.limits["건폐율"] != null },
        { ask: { sigungu: "99999", zone: "UQA122" }, want: r => r.status === "no_value" && r.region === null },
        { ask: { sigungu: "11680", zone: "없는이름" }, want: r => r.zone.kind === "not_a_zone" && r.status === "no_value" },
    ]
    for (const c of cases) {
        const r = await law.getScaleLimits(c.ask)
        if (!c.want(r)) fail(`사례가 기대와 다름: ${JSON.stringify(c.ask)}`)
    }
    // 걸친 대지(필지 방식): 가중평균(60:40 → 56%·220%), 부분마다(가장 작은 부분 > 330㎡), 원자료 충돌(값을 하나로 정하지 않고 대안을 낸다)
    const zs = (...parts) => parts.map(([code, share]) => ({ code, share, sources: [{ sgg: "11680", area_m2: share * 900 }] }))
    const parcels = [
        { ask: { parcel: { zones: zs(["UQA122", 0.6], ["UQA123", 0.4]) }, siteArea: 500, northZone: "UQA122" },
          want: r => r.status === "ok" && r.span.mode === "weighted" && r.span.smallest.area === 200 && r.limits["건폐율"].value === 56 && r.limits["용적률"].value === 220
              && r.area.building_area_max === 280 && r.area.floor_area_max === 1100 && r.region.sigungu_from === "zone_source" && r.sunlight.status === "ok" },
        { ask: { parcel: { zones: zs(["UQA122", 0.6], ["UQA123", 0.4]) }, siteArea: 1000 },
          want: r => r.span.mode === "each" && r.per_part.length === 2 && r.per_part[1].area === 400 && r.area.building_area_max === 560 && r.area.floor_area_max === 2200 && !("건폐율" in r.limits) },
        { ask: { parcel: { zones: zs(["UQA122", 0.7], ["UQA123", 0.5]), conflict: true, conflicts: [{ codes: ["UQA122", "UQA123"], share: 0.2 }] }, siteArea: 500 },
          want: r => r.status === "conflict" && r.span.mode === "conflict" && r.alternatives.length === 2 && r.alternatives[0].assume_valid[0] === "UQA122" && r.sunlight === null },
        { ask: { parcel: { pnu: "1168010600109450010", zones: [{ code: "UQA122", share: 1 }] }, siteArea: 500 },
          want: r => r.span.mode === "single" && r.region.sigungu_from === "pnu" && r.limits["용적률"].value === 200 && r.area.floor_area_max === 1000 },
    ]
    for (const c of parcels) {
        const r = await law.getParcelLimits(c.ask)
        if (!c.want(r)) fail(`걸친 대지의 사례가 기대와 다름: ${JSON.stringify(c.ask)}`)
    }
    // 법령·조례의 본문(묶음 law · ordin)
    const text = [
        ["법령을 약칭으로 찾기", async () => (await law.findLaw("국토계획법"))?.name === "국토의 계획 및 이용에 관한 법률"],
        ["없는 법령", async () => (await law.findLaw("없는법")) === null && (await law.getArticle("없는법", "제1조")) === null],
        ["법령 목록 좁히기", async () => (await law.listLaws({ tier: 0 })).some(x => x.name === "건축법") && (await law.listLaws({ q: "건축법" })).length >= 3],
        ["건축법 제55조", async () => { const a = await law.getArticle("건축법", "55"); return a.title === "건축물의 건폐율" && a.jo === "005500" && a.text.startsWith("제55조(건축물의 건폐율)") && a.refs[0].doc.startsWith("law:") }],
        ["가지 조문", async () => (await law.getArticle("건축법", "4의2"))?.jo === "000402" && (await law.getArticle("건축법", "000402"))?.number === "제4조의2"],
        ["법령의 목차", async () => { const g = await law.getLaw("건축법"); return g.articles.length > 100 && !("text" in g.articles[0]) && g.addenda.count > 0 }],
        ["별표", async () => (await law.getAttachment("건축법 시행령", "별표 1"))?.title.startsWith("용도별 건축물의 종류") && (await law.getAttachment("건축법 시행령", "별표 999")) === null],
        ["부칙", async () => (await law.getAddenda("건축법")).items.length > 0],
        ["조례를 시군구 코드로", async () => (await law.getOrdinance({ sigungu: "11680", kind: "도시계획" }, "제44조"))?.title === "용도지역 안에서의 건폐율"],
        ["규모검토의 근거 조문이 본문에 있는가", async () => { const r = await law.getScaleLimits({ sigungu: "11680", zone: "UQA122" }); const k = r.limits["건폐율"].ordinance_key; const a = await law.getOrdinance({ id: k.doc.split(":")[1] }, k.article); return a != null && a.text.includes(r.limits["건폐율"].line.trim()) }],
        ["조례 목록", async () => (await law.listOrdinances({ kind: "주차장" })).length > 100 && (await law.getOrdinance({ id: "0" })) === null],
    ]
    for (const [name, test] of text) {
        let ok = false
        try { ok = await test() } catch (e) { fail(`본문 사례에서 오류: ${name} — ${e.message}`); continue }
        if (!ok) fail(`본문 사례가 기대와 다름: ${name}`)
    }
    return cases.length + parcels.length + text.length
}

/** tools.json 에서 쓸 수 있다고 적은 도구의 함수가 모듈에 있는지 */
async function checkTools() {
    const law = createClient()
    const t = await law.listTools()
    for (const tool of t.tools.filter(x => x.status === "available")) {
        // 도구에 방식이 하나 더 있으면(get_scale_limits 의 필지 방식) 그쪽 함수도 본다
        for (const call of [tool.call, tool.parcel?.call].filter(Boolean)) {
            const fn = call.function.split("(")[0]
            if (typeof law[fn] !== "function") fail(`tools.json 의 ${tool.name} 이 가리키는 함수가 없음: ${fn}`)
        }
    }
    return { available: t.tools.filter(x => x.status === "available").length, planned: t.tools.filter(x => x.status === "planned").length }
}

async function run() {
    // 1) 데이터 파일이 목록과 같은가
    const m = await checkManifest()
    // 2) 공개하면 안 될 글이 없는가
    const scanned = await checkPublic()
    // 3) 조회 모듈의 사례
    const cases = await checkCases()
    // 4) 도구 목록과 모듈이 맞는가
    const tools = await checkTools()
    console.log(`데이터 파일 ${m.files}개(목록과 같음: ${!fails.some(f => /manifest|크기|sha256/.test(f))}), 글 파일 ${scanned}개 훑음, 사례 ${cases}건, 도구 ${tools.available}개 사용 가능 · ${tools.planned}개 예정`)
    console.log(`묶음: ${m.meta.version}, 더한 데이터의 라이선스 ${m.meta.license?.added_data?.spdx ?? "정하는 중"}, 만든 커밋 ${m.built_from.archlaw_commit}${m.built_from.uncommitted_changes ? "(+커밋 전 변경 — 올리기 전에 다시 내보낸다)" : ""}`)
    if (fails.length) { console.error("실패:\n- " + fails.join("\n- ")); process.exit(1) }
    console.log("통과")
}

run()
