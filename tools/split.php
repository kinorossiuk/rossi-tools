<?php
declare(strict_types=1);
?>
<main class="split-view" id="split-view">
  <header class="split-header">
    <a class="brand" href="/">ROSSI<span>•</span>TOOLS</a>
    <h1>화면 분할</h1>
    <div class="phase-strip">
      <div id="phase-tabs" role="tablist" aria-label="작업 탭"></div>
      <button id="phase-add" type="button" title="새 탭 추가" aria-label="새 탭 추가">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>
      </button>
    </div>
    <a href="/" class="split-home">대시보드</a>
    <form class="logout-form" method="post" action="/tools/split/">
      <input type="hidden" name="action" value="logout">
      <input type="hidden" name="csrf" value="<?= e((string) $auth['csrf']) ?>">
      <button type="submit">로그아웃</button>
    </form>
  </header>

  <div class="split-toolbar">
    <button type="button" id="toggle-sources" aria-controls="split-sources" aria-expanded="true" title="사이트와 도구 목록">
      <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M10 4v16"/></svg>
      목록
    </button>
    <button type="button" id="phase-edit" title="탭 이름과 순서 변경, 복제 또는 삭제">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m14 6 4 4M4 20l4-1L21 6l-4-4L4 15Z"/></svg>
      탭 편집
    </button>
    <div class="split-count" role="group" aria-label="화면 개수">
      <button type="button" data-count="1" aria-label="1분할" title="1번 화면만 보기">
        <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="3" width="20" height="18" rx="2"/></svg>
        1<span>분할</span>
      </button>
      <button type="button" data-count="2" aria-label="2분할">
        <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="3" width="20" height="18" rx="2"/><path d="M12 3v18"/></svg>
        2<span>분할</span>
      </button>
      <button type="button" data-count="3" aria-label="3분할">
        <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="3" width="20" height="18" rx="2"/><path d="M12 3v18m0-9h10"/></svg>
        3<span>분할</span>
      </button>
      <button type="button" data-count="4" aria-label="4분할">
        <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="3" width="20" height="18" rx="2"/><path d="M12 3v18M2 12h20"/></svg>
        4<span>분할</span>
      </button>
      <button type="button" data-count="5" aria-label="5분할">
        <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="3" width="20" height="18" rx="2"/><path d="M9 3v18m6-18v18M9 12h13"/></svg>
        5<span>분할</span>
      </button>
      <button type="button" data-count="6" aria-label="6분할">
        <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="3" width="20" height="18" rx="2"/><path d="M9 3v18m6-18v18M2 12h20"/></svg>
        6<span>분할</span>
      </button>
    </div>
    <button type="button" id="split-rotate" aria-label="분할 방향 전환" title="좌우·상하 전환">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9a8.5 8.5 0 0 1 15-2l1 2m-5 0h5V4M20 15A8.5 8.5 0 0 1 5 17l-1-2m5 0H4v5"/></svg>
      <span>방향 전환</span>
    </button>
    <button type="button" id="split-even" aria-label="분할 비율 초기화" title="분할 비율 초기화">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v18M3 12h6m-3-3-3 3 3 3m9-3h6m-3-3 3 3-3 3"/></svg>
      <span>균등 분할</span>
    </button>
  </div>

  <div class="split-body">
    <button type="button" class="source-shade" aria-label="목록 닫기" tabindex="-1"></button>
    <aside class="split-sources" id="split-sources" aria-label="화면에 추가할 항목">
      <div class="sources-heading">
        <strong id="source-target" aria-live="polite"></strong>
        <button type="button" id="close-sources" aria-label="목록 접기">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m14 6-6 6 6 6"/></svg>
        </button>
      </div>
      <form id="direct-url-form" autocomplete="off" novalidate>
        <label for="direct-url">URL 직접 입력</label>
        <div class="direct-url-row">
          <input id="direct-url" type="url" inputmode="url" spellcheck="false" autocapitalize="off" placeholder="https://…" aria-describedby="direct-url-note direct-url-error" required>
          <button type="submit">열기</button>
        </div>
        <p id="direct-url-note">이 칸에 주소가 저장됩니다. 로그인 정보가 담긴 링크는 피하세요.</p>
        <p id="direct-url-error" role="alert"></p>
      </form>
      <input id="source-search" type="search" aria-label="사이트와 도구 검색" placeholder="사이트와 도구 검색" autocomplete="off">
      <div class="source-groups">
        <section class="site-group">
          <div class="source-caption">
            <h2>업무 사이트</h2>
            <a href="/#work-links" target="_blank" rel="noopener noreferrer" title="대시보드에서 업무 링크 관리">링크 관리 ↗</a>
          </div>
          <select id="source-filter" aria-label="업무 링크 필터" hidden></select>
          <div id="site-list" class="source-list"></div>
          <p id="site-empty"></p>
        </section>
        <section>
          <div class="source-caption"><h2>도구</h2></div>
          <div id="tool-list" class="source-list">
            <?php foreach ($tools as $slug => $tool): ?>
              <button type="button" draggable="true" data-source="tool:<?= e($slug) ?>" data-path="<?= e($tool['path']) ?>">
                <span class="tool-symbol" aria-hidden="true"><?= e(['qr' => 'QR', 'url-shortener' => '↗', 'sms' => '✉', 'test-data' => '01', 'json' => '{}', 'temporary-note' => '✎', 'timer' => '◷'][$slug] ?? '＋') ?></span>
                <span class="source-name"><?= e($tool['name']) ?></span>
              </button>
            <?php endforeach; ?>
          </div>
          <p id="tool-empty" hidden>검색 결과가 없습니다.</p>
        </section>
      </div>
      <p class="source-hint">항목을 클릭하거나 원하는 칸으로 끌어 놓으세요.</p>
    </aside>
    <div id="split-boards"></div>
  </div>

  <footer class="split-footer">
    <nav class="pane-jumps" aria-label="화면으로 이동">
      <?php for ($i = 1; $i <= 6; $i++): ?>
        <button type="button" aria-label="<?= $i ?>번 화면으로 이동"><?= $i ?></button>
      <?php endfor; ?>
    </nav>
    <span id="split-status" role="status"></span>
    <span id="save-status" role="status"></span>
    <button type="button" id="save-this-window" hidden>이 창 저장</button>
  </footer>
  <noscript>화면 분할을 사용하려면 JavaScript를 켜 주세요.</noscript>

  <dialog id="back-dialog" role="alertdialog" aria-modal="true" aria-labelledby="back-heading" aria-describedby="back-target back-warning">
    <div class="back-context">
      <strong>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10.3 4a2 2 0 0 1 3.4 0l8.1 14a2 2 0 0 1-1.7 3H3.9a2 2 0 0 1-1.7-3zM12 9v5m0 3v.2"/></svg>
        경고
      </strong>
      <span id="back-target"></span>
    </div>
    <h2 id="back-heading">이전 페이지로 돌아갈까요?</h2>
    <p id="back-warning">저장하지 않은 내용이 사라질 수 있습니다.</p>
    <div class="back-actions">
      <button type="button" id="back-cancel" autofocus>취소</button>
      <button type="button" id="back-confirm">뒤로 가기</button>
    </div>
  </dialog>

  <dialog id="phase-dialog" aria-labelledby="phase-heading">
    <form id="phase-form">
      <h2 id="phase-heading"></h2>
      <label for="phase-name">탭 이름</label>
      <input id="phase-name" name="name" maxlength="30" required placeholder="예) cbt 2차" autocomplete="off">
      <div id="phase-order" hidden>
        <label for="phase-position">탭 순서</label>
        <select id="phase-position"></select>
        <small>상단 탭을 끌어서 옮길 수도 있습니다. 키보드에서는 탭에 초점을 두고 Shift와 좌우 방향키를 함께 누르세요.</small>
      </div>
      <p>이 브라우저에 탭별 사이트와 도구, 필터, 화면 개수(1~6개)를 자동 저장합니다. 2개 이상일 때는 방향과 비율도 각각 기억합니다. 다시 로그인하면 배치를 복원합니다. 각 사이트의 로그인 상태와 입력 내용은 분할 설정에 저장하지 않습니다.</p>
      <div class="phase-buttons">
        <button type="button" id="phase-delete">삭제</button>
        <button type="button" id="phase-copy">복제</button>
        <button type="button" id="phase-cancel">취소</button>
        <button type="submit" id="phase-save">저장</button>
      </div>
    </form>
  </dialog>
</main>

<template id="pane-template">
  <section class="split-pane">
    <header class="pane-bar">
      <button type="button" class="pane-back" hidden disabled aria-label="이 창에서 뒤로 가기" aria-haspopup="dialog" aria-controls="back-dialog" title="이 창에서 이전 페이지로 이동">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12H4m7-7-7 7 7 7"/></svg>
        <span>뒤로</span>
      </button>
      <button type="button" class="pane-pick" title="이 칸에 열 항목 선택">
        <span class="pane-index"></span>
        <span class="pane-name"></span>
        <small class="pane-host"></small>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
      </button>
      <button type="button" class="pane-mode" hidden aria-pressed="false">창 전용</button>
      <button type="button" class="pane-window" aria-label="새 창" title="이 칸 위치에 별도 창으로 열기">
        <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="6" width="18" height="14" rx="2"/><path d="M3 10h18"/></svg>
        <span>새 창</span>
      </button>
      <a class="pane-link" title="새 탭에서 열기" aria-label="새 탭에서 열기" target="_blank" rel="noopener noreferrer">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 5H4v15h15v-6M11 13 21 3m-8 0h8v8"/></svg>
      </a>
      <button type="button" class="pane-zoom" title="크게 보기" aria-label="크게 보기">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 10V4h6m4 0h6v6m0 4v6h-6m-4 0H4v-6"/></svg>
      </button>
      <button type="button" class="pane-clear" title="이 칸 비우기" aria-label="이 칸 비우기">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M6 18 18 6"/></svg>
      </button>
    </header>
    <div class="pane-body"></div>
  </section>
</template>

<template id="window-template">
  <div class="window-card">
    <div>
      <strong></strong>
      <div class="previous-window">
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-9v.2"/></svg>
        중복 창을 막기 위해 자동 열기를 멈췄습니다.
      </div>
      <p class="pane-message"></p>
      <div class="window-actions">
        <button type="button" class="window-launch">창 열기</button>
        <a target="_blank" rel="noopener noreferrer" title="PC Chrome에서는 우클릭 후 ‘분할 뷰에서 링크 열기’를 선택할 수 있습니다.">새 탭에서 열기 ↗</a>
      </div>
      <button type="button" class="window-embed">창 전용 끄고 분할 안에서 열기</button>
    </div>
  </div>
</template>
