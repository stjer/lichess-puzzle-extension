const $ = s => document.querySelector(s);
const PLACEMENT = /^[pnbrqkPNBRQK1-8]+(\/[pnbrqkPNBRQK1-8]+){7}$/;
const PAGE = 50;
const store = {
  get: keys => chrome.storage.local.get(keys),
  set: obj => chrome.storage.local.set(obj),
  remove: keys => chrome.storage.local.remove(keys),
};

let before = null;          // 다음 페이지 기준 시각
let all = [];               // 불러온 전체 기록 (필터와 무관하게 보관)
let reviewed = new Set();   // 복습 완료한 퍼즐 ID
let lastId = null;          // 마지막으로 클릭한 퍼즐 (초록 강조)
let openMode = "reuse";     // "reuse" | "new"

function msg(text, isErr) { const m = $("#msg"); m.textContent = text || ""; m.className = isErr ? "err" : ""; }

// ---------- URL ----------
function analysisUrl(fen) {
  const color = fen.trim().split(/\s+/)[1] === "b" ? "black" : "white";
  return "https://lichess.org/analysis/" + fen.trim().replace(/\s+/g, "_") + "?color=" + color;
}
function editorUrl(fen) {
  const p = fen.trim().split(/\s+/)[0];
  if (!PLACEMENT.test(p)) throw new Error("올바른 FEN이 아닙니다.");
  return "https://lichess.org/editor/" + p + "_w_-_0_1?variant=fromPosition&color=white";
}

// ---------- 열기 ----------
// reuse: 현재 탭이 Lichess 분석기/편집기면 그 탭을 이동, 아니면 열려 있는 분석기 탭으로 이동, 없으면 새 탭.
// new: 항상 새 탭.
const LICHESS_BOARD = /^https:\/\/lichess\.org\/(analysis|editor)/;
async function openUrl(url) {
  try {
    if (openMode === "reuse") {
      const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (active && active.url && LICHESS_BOARD.test(active.url)) {
        await chrome.tabs.update(active.id, { url });
        return;
      }
      const found = await chrome.tabs.query({ url: ["https://lichess.org/analysis*", "https://lichess.org/editor*"] });
      if (found.length) {
        await chrome.tabs.update(found[0].id, { url, active: true });
        await chrome.windows.update(found[0].windowId, { focused: true });
        return;
      }
    }
    await chrome.tabs.create({ url });
  } catch (e) {
    msg("탭을 열지 못했습니다: " + e.message, true);
  }
}

// ---------- 탭 ----------
function activateTab(name) {
  document.querySelectorAll("nav button, section").forEach(e => e.classList.remove("on"));
  document.querySelector('nav button[data-tab="' + name + '"]').classList.add("on");
  $("#" + name).classList.add("on");
  msg("");
  if (name === "link") autofillPuzzle(false);
}
document.querySelectorAll("nav button").forEach(b => b.addEventListener("click", () => activateTab(b.dataset.tab)));

// 탭 구성: 일반 페이지는 히스토리 먼저, lichess.org/training 페이지는 퍼즐 링크 먼저.
const TAB_ORDER = {
  default: ["history", "link", "text", "image"],
  training: ["link", "history", "text", "image"],
};
let layout = null;
// 패널을 열 때 현재 탭으로 구성을 정한다. 이후 페이지를 옮겨 다녀도 구성과 보고 있는 탭은 바뀌지 않는다.
// 패널이 열려 있는 동안 처음으로 training 페이지를 만나면 '퍼즐 링크 우선'으로만 바뀌고(보고 있는 탭은 유지),
// 한 번 퍼즐 링크 우선이 되면 패널을 닫을 때까지 유지한다.
async function applyLayout(initial) {
  if (layout === "training") return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const mode = tab && tab.url && tab.url.startsWith("https://lichess.org/training") ? "training" : "default";
  if (mode === layout) return;
  layout = mode;
  const nav = document.querySelector("nav");
  TAB_ORDER[mode].forEach(t => nav.appendChild(nav.querySelector('[data-tab="' + t + '"]')));
  if (initial) activateTab(TAB_ORDER[mode][0]);   // 패널을 처음 열 때만 첫 번째 탭을 보여준다
}
async function refresh() {
  await applyLayout();
  if (linkOn()) autofillPuzzle(false);
}
$("#openMode").addEventListener("change", () => {
  openMode = $("#openMode").value;
  store.set({ openMode });
});

// ---------- 히스토리 ----------
async function loadHistory(more) {
  const token = $("#token").value.trim();
  if (!token) return msg("토큰을 입력하세요.", true);
  if ($("#remember").checked) await store.set({ token, remember: true });
  else { await store.remove(["token"]); await store.set({ remember: false }); }
  if (!more) { all = []; before = null; renderList(); }
  msg("불러오는 중…");
  try {
    const u = new URL("https://lichess.org/api/puzzle/activity");
    u.searchParams.set("max", PAGE);
    if (before) u.searchParams.set("before", before);
    const r = await fetch(u.toString(), { headers: { Authorization: "Bearer " + token, Accept: "application/x-ndjson" } });
    if (r.status === 401 || r.status === 403) throw new Error("토큰이 올바르지 않거나 puzzle:read 권한이 없습니다.");
    if (r.status === 429) throw new Error("요청이 너무 많습니다. 잠시 후 다시 시도하세요.");
    if (!r.ok) throw new Error("Lichess 응답 오류 (" + r.status + ")");
    const page = (await r.text()).split("\n").filter(Boolean).map(l => JSON.parse(l));
    all = all.concat(page);
    if (page.length) before = page[page.length - 1].date;
    $("#more").hidden = page.length < PAGE;
    renderList();
    if (!page.length) msg(more ? "더 이상 기록이 없습니다." : "풀이 기록이 없습니다.");
  } catch (e) {
    msg(e instanceof TypeError ? "네트워크 오류입니다. 연결을 확인하세요." : e.message, true);
  }
}

async function copyText(t) {
  try { await navigator.clipboard.writeText(t); return true; } catch (e) {}
  try {
    const ta = document.createElement("textarea");
    ta.value = t; ta.style.cssText = "position:fixed;opacity:0";
    document.body.appendChild(ta); ta.select();
    const ok = document.execCommand("copy"); ta.remove(); return ok;
  } catch (e) { return false; }
}

function markLast(id, row) {
  lastId = id;
  store.set({ last: id });
  document.querySelectorAll(".row.last").forEach(r => r.classList.remove("last"));
  row.classList.add("last");
}

function renderRow(d) {
  const p = d.puzzle;
  const row = document.createElement("div");
  row.className = "row" + (p.id === lastId ? " last" : "") + (reviewed.has(p.id) ? " done" : "");

  // 퍼즐 ID: 클릭하면 퍼즐 링크를 복사한다.
  const idBtn = document.createElement("button");
  idBtn.type = "button"; idBtn.className = "pid"; idBtn.title = "퍼즐 링크 복사"; idBtn.textContent = "#" + p.id;
  idBtn.addEventListener("click", async () => {
    markLast(p.id, row);
    const ok = await copyText("https://lichess.org/training/" + p.id);
    idBtn.textContent = ok ? "복사됨 ✓" : "복사 실패";
    setTimeout(() => { idBtn.textContent = "#" + p.id; }, 1200);
  });

  // 본문: 해당 포지션의 분석기를 연다. (Ctrl/Shift/휠 클릭은 브라우저 기본 새 탭 동작)
  // p.fen은 상대의 마지막 수(lastMove)가 이미 반영된, 풀이자가 둘 차례의 포지션이다.
  const a = document.createElement("a");
  a.className = "main"; a.target = "_blank"; a.rel = "noopener"; a.href = analysisUrl(p.fen);
  const b = document.createElement("b"); b.textContent = (d.win ? "✓" : "✗") + (p.rating ? "  ★" + p.rating : "");
  const s = document.createElement("small");
  s.textContent = new Date(d.date).toLocaleDateString("ko-KR") + " · " + (p.themes || []).slice(0, 3).join(", ");
  a.append(b, s);
  a.addEventListener("click", e => {
    markLast(p.id, row);
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    openUrl(a.href);
  });
  a.addEventListener("auxclick", () => markLast(p.id, row));

  // 복습 완료 체크
  const rv = document.createElement("button");
  rv.type = "button"; rv.className = "rv" + (reviewed.has(p.id) ? " on" : "");
  rv.title = "복습 완료 표시"; rv.textContent = reviewed.has(p.id) ? "✔" : "☐";
  rv.addEventListener("click", () => {
    if (reviewed.has(p.id)) reviewed.delete(p.id); else reviewed.add(p.id);
    store.set({ reviewed: [...reviewed] });
    renderList();
  });

  row.append(idBtn, a, rv);
  $("#list").appendChild(row);
}

function renderList() {
  const onlyFail = $("#onlyFail").checked, hideDone = $("#hideDone").checked;
  const shown = all.filter(d => (!onlyFail || !d.win) && (!hideDone || !reviewed.has(d.puzzle.id)));
  $("#list").textContent = "";
  shown.forEach(renderRow);
  if (!all.length) return msg("");
  const fails = all.filter(d => !d.win).length;
  const done = all.filter(d => reviewed.has(d.puzzle.id)).length;
  let t = "실패 " + fails + " / 전체 " + all.length + " · 복습 완료 " + done;
  if ((onlyFail || hideDone) && !shown.length) t += " · 조건에 맞는 퍼즐이 없습니다. '더 보기'로 이전 기록을 불러오세요.";
  msg(t);
}
$("#onlyFail").addEventListener("change", () => { store.set({ onlyFail: $("#onlyFail").checked }); renderList(); });
$("#hideDone").addEventListener("change", () => { store.set({ hideDone: $("#hideDone").checked }); renderList(); });
$("#loadHist").addEventListener("click", () => loadHistory(false));
$("#more").addEventListener("click", () => loadHistory(true));

// ---------- 퍼즐 링크 ----------
function puzzleId(s) {
  s = s.trim();
  const m = s.match(/lichess\.org\/training\/(?:[^/?#]+\/)?([A-Za-z0-9]{5})(?:[/?#]|$)/) || s.match(/^([A-Za-z0-9]{5})$/);
  const id = m && m[1];
  return id === "short" ? null : id;
}
async function puzzleFen(id) {
  const r = await fetch("https://lichess.org/api/puzzle/" + id);
  if (!r.ok) throw new Error("퍼즐을 찾지 못했습니다. (" + r.status + ")");
  const d = await r.json();
  const full = new Chess();
  if (!full.load_pgn(d.game.pgn)) throw new Error("퍼즐 기보를 읽지 못했습니다.");
  const hist = full.history({ verbose: true });
  const first = d.puzzle.solution[0].slice(0, 4);
  // initialPly 기준이 1 차이 날 수 있어, 풀이 첫 수가 합법인 쪽을 고른다.
  for (const n of [d.puzzle.initialPly + 1, d.puzzle.initialPly]) {
    const g = new Chess();
    for (let i = 0; i < n && i < hist.length; i++) g.move(hist[i]);
    if (g.moves({ verbose: true }).some(m => m.from + m.to === first)) return g.fen();
  }
  throw new Error("퍼즐 포지션을 계산하지 못했습니다.");
}
// ---------- 현재 탭에서 퍼즐 ID 감지 ----------
// 열려 있는 탭 안에서 실행되는 함수 (직렬화되므로 바깥 변수를 쓰지 않는다).
function readPuzzleIdFromPage() {
  const RESERVED = ["daily", "short"];   // /training/daily, /training/short는 퍼즐 ID가 아니라 경로·테마 이름
  const RE = /^\/training\/(?:[^/?#]+\/)?([A-Za-z0-9]{5})(?:[/?#]|$)/;
  // 1) 화면에 표시된 퍼즐 링크: 다음 퍼즐로 넘어가도 JS가 갱신하므로 가장 정확하다.
  for (const a of document.querySelectorAll('.puzzle__side a[href^="/training/"]')) {
    const m = (a.getAttribute("href") || "").match(RE);
    if (m && !RESERVED.includes(m[1])) return { id: m[1], source: "화면" };
  }
  // 2) 화면 텍스트의 "#abcde"
  const metas = document.querySelector(".puzzle__side__metas");
  const mt = metas && metas.textContent.match(/#([A-Za-z0-9]{5})\b/);
  if (mt) return { id: mt[1], source: "화면" };
  // 3) 페이지를 처음 불러올 때의 데이터: 다음 퍼즐로 넘어간 뒤에는 오래된 값일 수 있다.
  try {
    const j = JSON.parse(document.getElementById("page-init-data").textContent);
    const id = j.data && j.data.puzzle && j.data.puzzle.id;
    if (id) {
      // 오늘의 퍼즐 페이지는 다음 퍼즐로 넘어가지 않으므로 초기 데이터가 항상 현재 퍼즐이다.
      const daily = /^\/training\/daily/.test(location.pathname);
      return { id, source: daily ? "오늘의 퍼즐" : "초기 데이터", stale: !daily };
    }
  } catch (e) {}
  return null;
}

async function detectPuzzleIdFromTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.url || !tab.url.startsWith("https://lichess.org/")) return null;
  // 주소가 /training/{id} 형태면 그대로 사용 (daily, short는 경로·테마 이름이라 제외하고 화면에서 읽는다)
  const m = tab.url.match(/^https:\/\/lichess\.org\/training\/(?:[^/?#]+\/)?([A-Za-z0-9]{5})(?:[/?#]|$)/);
  if (m && !["daily", "short"].includes(m[1])) return { id: m[1], source: "주소" };
  if (!tab.url.startsWith("https://lichess.org/training")) return null;
  try {
    const [res] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: readPuzzleIdFromPage });
    return (res && res.result) || null;
  } catch (e) { return null; }
}

let autoFilled = "";   // 마지막으로 자동 입력한 값 (사용자가 직접 입력한 값은 덮어쓰지 않기 위함)
async function autofillPuzzle(force) {
  const input = $("#puzzleUrl"), note = $("#puzzleNote");
  const cur = input.value.trim();
  if (!force && cur && cur !== autoFilled) return;
  const found = await detectPuzzleIdFromTab();
  if (!found) {
    if (force) note.textContent = "현재 탭에서 퍼즐을 찾지 못했습니다. Lichess 퍼즐 페이지를 연 상태에서 다시 시도하세요.";
    return;
  }
  const link = "https://lichess.org/training/" + found.id;
  input.value = link; autoFilled = link;
  note.textContent = "현재 탭에서 감지: #" + found.id + " (" + found.source + ")" +
    (found.stale ? " · 다음 퍼즐로 넘겼다면 오래된 값일 수 있습니다. '현재 탭에서 퍼즐 가져오기'를 눌러 확인하세요." : "");
}
const linkOn = () => $("#link").classList.contains("on");
$("#grabPuzzle").addEventListener("click", () => autofillPuzzle(true));
// 입력칸의 퍼즐(없으면 현재 탭에서 감지한 퍼즐)의 링크를 https://lichess.org/training/{ID} 형태로 복사한다.
$("#copyPuzzle").addEventListener("click", async () => {
  const btn = $("#copyPuzzle");
  let id = puzzleId($("#puzzleUrl").value);
  if (!id) { const f = await detectPuzzleIdFromTab(); id = f && f.id; }
  if (id === "daily") {   // 오늘의 퍼즐 링크 → 실제 퍼즐 ID
    try { id = (await (await fetch("https://lichess.org/api/puzzle/daily")).json()).puzzle.id; } catch (e) { id = null; }
  }
  if (!id) return msg("복사할 퍼즐을 찾지 못했습니다.", true);
  const ok = await copyText("https://lichess.org/training/" + id);
  btn.textContent = ok ? "복사됨 ✓" : "복사 실패";
  setTimeout(() => { btn.textContent = "복사"; }, 1200);
});
chrome.tabs.onActivated.addListener(refresh);
chrome.tabs.onUpdated.addListener((id, info, tab) => {
  if (tab.active && (info.url || info.status === "complete")) refresh();
});
window.addEventListener("focus", refresh);   // 패널을 다시 클릭할 때

$("#openPuzzle").addEventListener("click", async () => {
  const id = puzzleId($("#puzzleUrl").value);
  if (!id) return msg("Lichess 퍼즐 링크(…/training/abcde) 또는 5자리 ID를 입력하세요.", true);
  msg("불러오는 중…");
  try { await openUrl(analysisUrl(await puzzleFen(id))); msg(""); }
  catch (e) { msg(e instanceof TypeError ? "네트워크 오류입니다." : e.message, true); }
});

// ---------- FEN / PGN ----------
function fenFromText(t) {
  t = t.trim();
  const g = new Chess();
  if (PLACEMENT.test(t.split(/\s+/)[0])) {
    const f = t.split(/\s+/);
    const fen = [f[0], f[1] || "w", f[2] || "-", f[3] || "-", f[4] || "0", f[5] || "1"].join(" ");
    if (!g.load(fen)) throw new Error("올바른 FEN이 아닙니다. (킹 1개씩, 기물 배치를 확인하세요)");
  } else if (!t || !g.load_pgn(t)) {
    throw new Error("FEN 또는 PGN을 인식하지 못했습니다.");
  }
  return g.fen();
}
$("#openText").addEventListener("click", () => {
  try { openUrl(analysisUrl(fenFromText($("#textIn").value))); msg(""); } catch (e) { msg(e.message, true); }
});

// ---------- 이미지 (외부 OCR → Lichess 편집기) ----------
$("#openEditor").addEventListener("click", () => {
  try { openUrl(editorUrl($("#ocrFen").value)); msg(""); } catch (e) { msg(e.message, true); }
});

// ---------- 초기화 ----------
(async () => {
  const S = await store.get(["token", "remember", "onlyFail", "hideDone", "last", "reviewed", "openMode"]);
  reviewed = new Set(S.reviewed || []);
  lastId = S.last || null;
  openMode = S.openMode === "new" ? "new" : "reuse";
  $("#openMode").value = openMode;
  $("#onlyFail").checked = !!S.onlyFail;
  $("#hideDone").checked = !!S.hideDone;
  $("#remember").checked = !!S.remember;
  await applyLayout(true);
  if (S.token) { $("#token").value = S.token; loadHistory(false); }   // 저장된 토큰이 있으면 자동으로 불러온다
})();
