# FunCode Project Browser Design QA

- Source visual truth: `/Users/dengchenbo/.codex/generated_images/019f827b-0ac0-7f71-b9b8-43d23a5771c8/exec-4b08bebb-cfd3-4ed2-b15c-5ba3e86b324d.png`
- Browser-rendered implementation: `qa/project-browser-desktop-final.png`
- Combined visual comparison: `qa/project-browser-comparison-final.png`
- Viewport: 1600 × 900 for the final desktop capture; responsive checks at 1000 × 760 and 700 × 760.
- State: light theme, configuration open, current project set to `~/Downloads/other`, root expanded, `my` expanded, auto-refresh enabled in the final desktop capture.

## Full-view comparison evidence

The side-by-side comparison preserves the existing FunCode shell while matching the selected preview's primary change: an active blue configuration control above a floating white right-side drawer. The drawer has the same light border, restrained shadow, compact title row, project path, outlined open-folder action, search field, indented file tree, and refresh footer. The implementation intentionally retains the production configuration fields below the new project-browser module; the generated preview only showed the new module.

The source's center workspace contains a completed task while the browser implementation shows the existing empty-task state. This is test-data drift outside the requested configuration module and does not change the drawer's size, hierarchy, or interaction.

## Focused region comparison evidence

The right-side drawer was reviewed at native capture scale and in `qa/project-browser-comparison-final.png`. The active settings button, drawer alignment, close affordance, typography hierarchy, file indentation, row density, icon family, enabled toggle, and refresh affordance match the source intent. A separate crop was unnecessary because the drawer occupies roughly one quarter of each normalized comparison frame and all important labels and controls remain legible.

## Required fidelity surfaces

- Fonts and typography: passed. The existing Inter/system stack, weights, compact labels, path truncation, file-name ellipsis, and Chinese UI text preserve the source hierarchy.
- Spacing and layout rhythm: passed. The floating drawer no longer compresses the workspace, its top offset leaves room for the active configuration button, and the project tree has enough height to match the preview's airy vertical rhythm.
- Colors and visual tokens: passed. Existing FunCode white, cool-gray, navy, and indigo tokens are reused. Active, hover, disabled, loading, and error states remain coherent.
- Image quality and asset fidelity: passed. No new raster assets were required. Existing illustration assets remain untouched, and every new interface icon comes from the project's Phosphor icon library.
- Copy and content: passed. New labels use the approved preview copy: `配置`, `当前项目`, `打开文件夹`, `搜索项目文件…`, and `自动刷新`.
- Icons: passed. Folder, open-folder, file-type, search, refresh, close, disclosure, and settings icons share one consistent icon family and optical weight.
- States and interactions: passed. Configuration open/closed state, folder expansion, project search, manual refresh, automatic-refresh toggle, loading, empty folder, truncated result, and read-error states are implemented.
- Accessibility: passed. The drawer uses `inert` and `aria-hidden` when closed, the tree exposes tree-item expansion state, busy state is announced, inputs and icon buttons have accessible names, focus indicators remain visible, and reduced-motion preferences are honored.
- Responsive behavior: passed. `qa/project-browser-1000.png` and `qa/project-browser-700.png` show the drawer remaining usable without horizontal overflow; at narrow width it becomes a near-full-width overlay with an independently scrollable body.

## Comparison history

### Pass 1

- Earlier finding [P2]: the first implementation opened the drawer immediately below the top bar and hid the settings control, while the selected preview kept an active settings button above a lower floating drawer.
- Fix: retained the settings control in its active blue state, moved the drawer below it, and changed the drawer header action to a close icon.
- Post-fix visual evidence: `qa/project-browser-desktop-final.png` and `qa/project-browser-comparison-final.png`.

- Earlier finding [P2]: the first project tree collapsed vertically around its content, exposing the existing Agent section too early and making the new module denser than the preview.
- Fix: gave the tree a viewport-responsive minimum height and preserved internal scrolling for large projects.
- Post-fix visual evidence: `qa/project-browser-desktop-final.png`.

### Final interaction pass

- Primary interactions tested in the browser: open configuration, expand `my`, search for `tag`, clear search, manually refresh expanded directories, and disable auto-refresh.
- Actual sidecar behavior tested separately against the bundled protocol: root listing, nested `src` listing, recursive search, and rejection of `../` path traversal.
- Console/runtime check: no error overlay or failed application interaction appeared during the browser run. Direct console-log extraction was not repeated after the browser stopped local-page access; production typecheck, bundle, and build all passed.
- Remaining P0/P1/P2 findings: none.

## Follow-up polish

- [P3] The generated source shows a completed-task center state while the final browser capture uses the app's empty-task state. This does not affect the implemented configuration module.

final result: passed
