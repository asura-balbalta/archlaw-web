/**
 * fluent.js — Fluent UI Web Components 를 불러 등록하고, 밝은·어두운 테마의 색·글꼴 값을 넣는다.
 * 페이지는 이 파일 하나만 불러오면 <fluent-button> 같은 태그를 쓸 수 있다. 빌드 없음.
 *
 *   <script type="module" src="assets/fluent.js"></script>
 *
 * 흐름: 컴포넌트 묶음을 불러 등록 → 색 구성(시스템 설정 또는 <html data-theme>)에 맞는 테마를 넣음 → 바뀌면 다시 넣음
 */
import "./vendor/fluent-web-components-3.2.8.min.js"
import { webLightTheme, webDarkTheme } from "./vendor/fluent-tokens-1.0.0-alpha.25.bundle.mjs"

const dark = matchMedia("(prefers-color-scheme: dark)")

/** 지금 쓸 테마: <html data-theme="dark|light"> 가 있으면 그것, 없으면 시스템 설정 */
function currentTheme() {
    const forced = document.documentElement.dataset.theme
    const isDark = forced ? forced === "dark" : dark.matches
    return isDark ? webDarkTheme : webLightTheme
}

export function applyTheme() {
    globalThis.Fluent.setTheme(currentTheme())
}

applyTheme()
dark.addEventListener("change", applyTheme)
new MutationObserver(applyTheme).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] })
