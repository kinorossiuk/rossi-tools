<?php
declare(strict_types=1);

$timerCssVersion = (string) (filemtime(__DIR__ . '/../static/timer.css') ?: '1');
$timerJsVersion = (string) (filemtime(__DIR__ . '/../static/timer.js') ?: '1');
?>
<link rel="stylesheet" href="/static/timer.css?v=<?= htmlspecialchars($timerCssVersion, ENT_QUOTES, 'UTF-8') ?>">
<main class="tool-view timer-tool" aria-labelledby="tool-title" data-timer-tool data-phase="ready">
  <header class="timer-heading">
    <h1 id="tool-title">
      <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="14" r="8.5"/><path d="M10 2h4M12 2v3m6.2 2.8 1.6-1.6M12 14l3-4"/></svg>
      집중 타이머
    </h1>
    <a class="back-link" href="/">← 모든 도구</a>
  </header>

  <div class="timer-console">
    <section class="timer-display" aria-label="현재 타이머 상태">
      <div class="timer-dial">
        <svg class="timer-scale" viewBox="0 0 320 320" aria-hidden="true">
          <circle class="timer-track" cx="160" cy="160" r="154"/>
          <circle id="timer-progress" cx="160" cy="160" r="154" pathLength="100" stroke-dasharray="100" transform="rotate(-90 160 160)"/>
          <circle class="timer-ticks" cx="160" cy="160" r="141" pathLength="60" stroke-dasharray=".12 .88"/>
          <circle class="timer-marks" cx="160" cy="160" r="138" pathLength="12" stroke-dasharray=".03 .97"/>
        </svg>
        <span id="timer-phase">준비</span>
        <output id="timer-remaining" role="timer" aria-live="off" aria-label="설정 시간">00:05:00</output>
        <span id="timer-target"></span>
      </div>
    </section>

    <div class="timer-controls">
      <div class="timer-settings">
        <div class="timer-caption">
          <h2 id="timer-duration-label">시간 설정</h2>
          <span id="timer-hint"></span>
        </div>
        <div class="timer-duration" role="group" aria-labelledby="timer-duration-label">
          <label><input id="timer-hours" type="number" min="0" max="99" inputmode="numeric" enterkeyhint="go" value="0">시간</label>
          <label><input id="timer-minutes" type="number" min="0" max="59" inputmode="numeric" enterkeyhint="go" value="5">분</label>
          <label><input id="timer-seconds" type="number" min="0" max="59" inputmode="numeric" enterkeyhint="go" value="0">초</label>
        </div>
        <div class="timer-adjust" role="group" aria-label="시간 조절">
          <button type="button" data-timer-adjust="-300" aria-label="5분 줄이기">−5분</button>
          <button type="button" data-timer-adjust="-60" aria-label="1분 줄이기">−1분</button>
          <button type="button" data-timer-adjust="60" aria-label="1분 늘리기">+1분</button>
          <button type="button" data-timer-adjust="300" aria-label="5분 늘리기">+5분</button>
        </div>
      </div>

      <div class="timer-actions">
        <button class="primary" id="timer-start" type="button" aria-keyshortcuts="Space">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4v16l13-8Z"/></svg>
          <span>시작</span>
        </button>
        <button class="primary" id="timer-pause" type="button" aria-keyshortcuts="Space" disabled hidden>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path class="timer-pause-icon" d="M6 5v14h4V5Zm8 0v14h4V5Z"/><path class="timer-play-icon" d="M6 4v16l13-8Z"/></svg>
          <span>일시정지</span>
        </button>
        <button id="timer-reset" type="button">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path class="timer-reset-icon" d="M4 4v6h6M4 10a8 8 0 1 1 1 7"/><path class="timer-clear-icon" d="m6 6 12 12M18 6 6 18"/></svg>
          <span>지우기</span>
        </button>
      </div>
      <p class="timer-shortcut"><kbd>Space</kbd> 시작 · 일시정지 · 계속</p>
      <p id="timer-status" role="status" aria-live="polite"></p>
    </div>
  </div>

  <section class="timer-options" aria-label="종료 알림 설정">
    <button id="timer-sound" type="button" aria-pressed="true">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9h4l5-4v14l-5-4H4Z"/><path class="timer-waves" d="M16 9a4 4 0 0 1 0 6m3-9a8 8 0 0 1 0 12"/><path class="timer-muted" d="m17 10 4 4m0-4-4 4"/></svg>
      종료 소리 <span aria-hidden="true">켜짐</span>
    </button>
    <button id="timer-notification" type="button" aria-describedby="timer-notification-copy">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 10a6 6 0 0 0-12 0c0 5-2 5-2 7h16c0-2-2-2-2-7ZM10 20q2 2 4 0M12 2v2"/></svg>
      브라우저 알림 <span>허용</span>
    </button>
  </section>
  <p class="timer-notice" id="timer-notification-copy"></p>
  <p class="timer-notice">타이머 탭을 열어 두세요. 기기가 절전 상태이면 알림이 늦거나 울리지 않을 수 있어요.</p>
  <p class="timer-notice" id="timer-storage-warning" hidden>브라우저 저장소를 사용할 수 없어 새로고침하면 설정이나 남은 시간이 사라질 수 있어요.</p>
</main>
<script src="/static/timer.js?v=<?= htmlspecialchars($timerJsVersion, ENT_QUOTES, 'UTF-8') ?>" defer></script>
