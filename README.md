# 건축 법규 데이터 (archlaw-web)

> 이 문서와 이 저장소의 코드·페이지는 AI(Claude)가 작성했습니다. 사람의 검토는 진행 중입니다.

한국 건축 법규 데이터를 **정적 파일**로 내놓는 곳입니다. 띄워 둔 서버가 없습니다. 사람과 에이전트가 같은 파일을 씁니다.

**법적 효력이 없는 참고 자료입니다.** 효력은 관보·공보에 실린 법령과 조례에 있습니다.

## 지금 들어 있는 것

규모검토에 필요한 값과 법령·조례의 본문입니다(묶음 `data/v0/`).

- 시군구 × 용도지역의 **건폐율·용적률 상한**과 근거(조례 조문과 그 줄, 시행령의 범위)
- 건축 조례의 **일조 높이 제한**(정북 경계선에서의 거리 구간마다의 최고 높이)
- 시군구 코드 → 조례, 용도지역 코드표, 둘 이상의 용도지역에 걸친 대지의 규칙 값(셈은 조회 모듈의 `getParcelLimits` 가 합니다)
- 건축 관련 **법령과 행정규칙의 본문**: 조문(조문마다 위임과 참조가 붙어 있음), 별표(서식 제외), 부칙
- 지방자치단체의 **건축·주차장·도시계획 조례의 글**(조문과 별표)과, 도시계획 조례의 용도지역 건축제한

기준일과 건수는 [`data/v0/meta.json`](data/v0/meta.json) 에 있습니다. 본문에서 낱말을 찾는 검색은 준비 중입니다(이름으로 찾는 것은 됩니다).

## 쓰는 법

| 길 | 어떻게 |
|---|---|
| 화면에서 | [`index.html`](index.html) 의 규모검토에서 지자체와 용도지역을 고릅니다. 법령과 조례는 [`law/`](law/) 에서 읽습니다 |
| 파일을 직접 | `data/v0/meta.json` 의 주소 규칙대로 받습니다. `scale/sigungu.json` 에서 시군구 코드의 조례 ID 를 찾고 `scale/ratio/<ID>.json` 을 받으면 그 조례의 용도지역별 값과 근거가 있습니다 |
| 에이전트로 | [`wmcp/`](wmcp/) 페이지와 도구 목록 [`wmcp/tools.json`](wmcp/tools.json). 브라우저에서는 `window.archlaw` 의 함수를 부릅니다 |
| 모듈로 | [`assets/archlaw.js`](assets/archlaw.js) — 브라우저와 Node 에서 같이 도는 모듈(의존성·빌드 없음) |

```js
import { createClient } from "./assets/archlaw.js"
const law = createClient()
const r = await law.getScaleLimits({ sigungu: "11680", zone: "UQA122", siteArea: 500 })
// r.limits["건폐율"].value → 60, r.limits["용적률"].value → 200, r.area.floor_area_max → 1000

// 둘 이상의 용도지역에 걸친 대지: 필지를 덮는 용도지역 조각과 비율을 넘깁니다(필지 → 용도지역 계산은 하지 않습니다)
const p = await law.getParcelLimits({
    parcel: { pnu: "1168010600109450010", zones: [{ code: "UQA122", share: 0.6 }, { code: "UQA123", share: 0.4 }] },
    siteArea: 500,
})
// p.span.mode → "weighted"(가장 작은 부분 200㎡ ≤ 330㎡), p.limits["건폐율"].value → 56, p.limits["용적률"].value → 220
```

결과의 `status` 가 `ok` 가 아니면 `notes`·`conditions`·`candidates` 를 함께 읽습니다. 걸친 대지는 `span.mode` 가 적용 방식입니다: `weighted`(면적 가중평균 — `limits`), `each`(부분마다 — `per_part`), `conflict`·`undetermined`(값을 하나로 정하지 않음 — `span.reason`). 지구단위계획, 용도지구·용도구역, 특례·완화 조문, 다른 법령의 제한은 값에 반영하지 않았습니다.

## 폴더

| 폴더 | 내용 |
|---|---|
| `data/v0/` | 데이터 묶음. 원본 프로젝트가 내보낸 것을 그대로 둔 것이고 **손으로 고치지 않습니다** |
| `assets/` | 조회 모듈 `archlaw.js`, 스타일, 외부 묶음(`vendor/`) |
| `law/` | 법령·조례를 읽는 화면 |
| `wmcp/` | 에이전트용 페이지와 도구 목록 |
| `tools/` | 점검 스크립트 |

## 점검

```bash
node tools/check.mjs
```

데이터 파일이 목록(`data/v0/manifest.json` 의 sha256)과 같은지, 조회 모듈이 정해 둔 사례에 같은 답을 내는지 봅니다.

## 출처와 라이선스

- **법령과 조례의 글**: 법제처 국가법령정보센터(https://www.law.go.kr)에서 받은 것입니다. 법령·조례는 저작권법 제7조에 따라 보호받지 않는 저작물입니다. 옮겨 쓸 때 출처를 밝히고, 글을 고치지 않고, 법적 효력이 없는 참고 자료임을 알립니다.
- **이 저장소가 더한 것**(조례에서 뽑은 값, 조문의 연결, 파일 구성, 검증 상태): [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/deed.ko)
- **코드**: MIT — [`LICENSE`](LICENSE)
- 외부 묶음: [`THIRD_PARTY.md`](THIRD_PARTY.md)

틀린 값을 찾으면 지자체, 용도지역, 틀린 값, 근거 조문을 적어 이슈로 알려 주세요.
