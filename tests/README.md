# Split view regression checks

`split.cjs` runs a temporary copy of the PHP app on loopback with an isolated
login, work links and short-link storage. Playwright supplies mock admin pages,
including one with framing disabled. The suite checks dashboard cards and the top navigation,
1–6 pane layouts, resizing and swapping, phase tabs and filters, saved settings,
cross-window changes, slow tool startup, narrow viewports and popup fallback.
Tab order checks cover dragging active and inactive tabs, keyboard moves,
editing positions on narrow screens, inserting and copying at a chosen position,
and preserving the active board, live drafts, saved filters and hidden layouts.
Single-pane checks cover the full workspace on desktop and mobile, holding
drafts during a 6 → 1 → 6 transition, and restoring one pane after tab
duplication, reload and login without opening hidden sites.
It upgrades an older four-slot layout, exercises both dividers on three-column
and three-row grids, and checks each layout's orientation and ratios across
pane count changes, reloads and login. It also checks that hidden URLs stay
idle on reload and mobile navigation preserves desktop sidebar visibility.
Direct URL checks cover opening a deployment link without registration,
rejecting invalid input, replacing a URL in a managed popup, preserving a
neighboring draft and restoring each pane independently across copies,
reloads and logins.
New and previously saved external links open a separate window automatically.
The close test keeps both a direct URL and a registered site open. Chromium
exercises cancelling and accepting the native tab-close prompt. Reopening
the workspace, changing phases and reloading must leave the original
windows untouched. Only an explicit retry should make a new site request.
The window group check uses real site popups, overrides the browser platform
to select the Mac code path and models a desktop that keeps only the last
activation in a burst. It verifies selected-last order on a wide grid and
one through six panes at 640 px, rapid reselection, cancellation on a phase
change and preservation of each draft. Panes 1, 2 and 6 use the same saved
link ID. After switching from six panes to two, relocating pane 2 and showing
it must raise pane 1 without reloading it. Closing pane 1 must leave the
recovery hint for pane 2 intact. Native macOS stacking still needs a desktop check.
Clicking **← 뒤로** must show a warning with the pane number and host.
Cancel, Escape and Enter with the default focus must preserve both drafts.
Double-clicking Back in the fourth pane must leave the warning open even
when the confirmation appears under the pointer.
Each explicit **뒤로 가기** returns only the selected popup by one page,
from edit to detail to list. Checks cover a history update on a site that rejects framing, the
first page, a return via Forward, a cancelled navigation in Chrome, a blocked
or closed window, and untouched drafts in a neighboring popup and panel.
The suite checks window reuse after a browser tab change, blocked popups without an iframe fallback,
per-link inline opt-in, changing the mode from either view, address
changes, stale edits and restoration after logout, an expired local PHP session
and cookie loss. A failed link-registry read must leave
previously saved links and pane assignments intact.
It opens the SMS settings screen without saving settings or sending messages.

```bash
npm install --prefix /tmp/rossi-browser-deps --cache /tmp/rossi-npm-cache playwright
NODE_PATH=/tmp/rossi-browser-deps/node_modules node tests/split.cjs
```

Set `PHP_BIN` and `CHROME_BIN` for alternative executables, or set `SPLIT_BROWSER`
to `firefox` or `webkit` with the corresponding Playwright engine installed.
`SPLIT_SHOTS` selects an optional screenshot directory for Chromium and Firefox.
The PHP test router does not apply Apache directives. On an isolated Apache
host, also check the response headers for `/tools/split/`, `/tools/json/` and
`/tools/json/?panel=1`. Only the last response, after login, should return a
single `X-Frame-Options: SAMEORIGIN` header. The others should return `DENY`.
The mock pages cannot establish whether an actual admin allows embedding or
whether its login works with a particular browser's cookie settings.

For a native focus check, open a second browser tab and assign a test HTTPS
site to the first pane. Navigate within its popup and type a draft. Switch
browser tabs and return, then click the workspace and select **열린 창 보기**.
Check which window is actually in front, that the draft and route remain
intact, and that the site received a single document request. The automated
test checks the requested target but cannot verify desktop window stacking.
On Mac Chrome, check that the popup title bar leaves **← 뒤로** visible.
Click it twice from the edit screen, confirming each time. Check that the same foreground window
returns to detail and then to the list. Repeat with a delayed leave prompt.
Repeat with different test sites in panes 2 and 1, in that order. After
opening pane 1, both windows should be above the workspace. Bring the
workspace forward and click **열린 창 보기** in each pane in turn. Both windows
should return together with the chosen one on top, without reloading either
site. Repeat with three through six panes and both orientations where available.
Repeat by selecting the same saved link from the list in both panes. Type
different drafts, change the layout, then click **이 칸에 창 열기** followed by
**열린 창 보기** in pane 2. Its new window and the original pane 1 window
should both be above the workspace. Check the original drafts in both old windows.
Also narrow the desktop browser to 640 CSS pixels with a mouse or trackpad.
Switch between panes 1 and 2, then switch phases during a group activation.
No delayed activation from the old phase should interrupt the new one.
Check that separate windows fit their panes on a laptop display. Hidden panes and closed windows
should stay out of the group.
Open a site in slot 6, drag its title to slot 4 and select five panes.
The group must leave the old popup behind. Select **이 칸에 창 열기** and check
that the new window opens at slot 4. A second click should reuse that window.
The automated check compares the requested coordinates and verifies that a
blocked attempt, a layout reversal and a retry preserve the original draft.
Also try a site that uses `Cross-Origin-Opener-Policy: same-origin`. After
returning to the workspace, expect **Alt + Tab** guidance and an explicit
new-window action without another automatic request.

# Focus timer regression checks

`timer.cjs` starts PHP on a random loopback port with a temporary login and
copies only the files needed by the dashboard and timer. It uses the real PHP
page, CSS and JavaScript. The tests simulate time, sound and notification
delivery. They do not contact a hosting account.

```bash
npm install --prefix /tmp/rossi-browser-deps --cache /tmp/rossi-npm-cache playwright
NODE_PATH=/tmp/rossi-browser-deps/node_modules node tests/timer.cjs
```

Set `PHP_BIN` and `CHROME_BIN` if PHP or Chrome are outside their default paths.
Set `TIMER_BROWSER` to `firefox` or `webkit` to test with those Playwright engines
when their browser binaries and dependencies are installed.

# Portrait generator regression checks

The browser check serves the real client files and the test-data HTML with PHP
blocks removed. It verifies generation, grouping metadata, reload restoration,
old cartoon-state isolation, cancellation, reset, image loading failures and
storage failures. It does not exercise PHP authentication or a production host.
The face check uses OpenCV's bundled frontal-face Haar detector and validates
ZIP integrity, JPG dimensions, unique contents, and exactly one detected face
per output image. Passing it does not guarantee Kanana device recognition.

Dependencies can stay outside the repository:

```bash
npm install --prefix /tmp/portrait-browser-deps --cache /tmp/portrait-npm-cache playwright
python3 -m venv /tmp/rossi-portrait-qa
/tmp/rossi-portrait-qa/bin/pip install opencv-python-headless==4.12.0.88
NODE_PATH=/tmp/portrait-browser-deps/node_modules PORTRAIT_QA_OUTPUT=/tmp/rossi-portrait-results node tests/portrait-generator.cjs
/tmp/rossi-portrait-qa/bin/python tests/check-portrait-faces.py /tmp/rossi-portrait-results
```

Set `CHROME_BIN` if Chrome is not installed at `/usr/bin/google-chrome`.
Face-detector results depend on the named OpenCV version. Inspect the generated
photos as well and check Kanana face detection and grouping on the real device.

# Private CBT checks

Use a checkout containing the pinned automation, API and three AI feature commits, Node.js, Bash
and PHP. The builder adds the URL and OS controls from `bin/cbt/` to the private
editor. It leaves the feature checkout and offline build untouched. These checks
use generated passwords and a disposable PHP server. They do not read DEV
credentials or connect to production.

```bash
python3 -IB bin/build-cbt.py
python3 -IB bin/build-cbt-api.py
python3 -IB bin/build-cbt-ai.py
python3 -IB bin/build-locked-tools.py
python3 -IB tests/cbt.py -b
python3 -IB tests/deploy_iwinv.py -b
NODE_PATH=/tmp/rossi-browser-deps/node_modules CHROME_BIN=/usr/bin/google-chrome node --test tests/cbt.cjs
```

Set `PHP_BIN` for a custom PHP CLI. With all three Playwright browsers installed,
set `ENGINES=chromium,firefox,webkit`. The production tool checks exercise the
dashboard menu at narrow and desktop widths, both passwords, tool-specific
locking, logout across tabs and a shared API link across both login screens.
They use temporary credentials and never contact production. The AI page checks cover separate sessions,
shared password failure limits, private file integrity, prompt privacy and
JSON import. The TC check also edits and exports a case. No model key or
external service is used. The API checks compare the authenticated
editor against the private HTML, reject obsolete downloads, and verify the
session-only HEAD check. A separate local server receives browser requests and
exercises CORS, preflight, errors and cancellation. Tests cover encrypted storage,
changing an environment value, importing from a link after login, JSON file
transfer, and isolation of credentials between requests. The server tests verify one-time enrollment,
rate limits, session isolation, expiry, logout, credential rotation and editor
integrity. They check the inlined JavaScript and shell syntax. Browser tests
cover URL pasting and protocol changes, per-target drafts, JSON round trips,
the three-step demo, guide layouts and cross-tab logout. They compare downloaded
installers with the reviewed templates, including Windows line endings. The
picker tests intercept the fixed loopback route with synthetic Android, iOS
and web data. They check that pairing is explicit, that switching targets keeps
drafts separate and that the private page only permits the local reader URL.
Use `python3 -IB dev-tools/automation/tests/bridge.py -b` on the automation
branch to exercise the reader with a temporary port and simulated devices. Running
the downloaded installers on actual hosts is a separate test. Deployment tests
use a local SFTP fixture, including failure and rollback cases.
