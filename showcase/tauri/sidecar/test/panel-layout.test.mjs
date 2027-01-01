import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const source = name => readFileSync(new URL('../../../panel/' + name, import.meta.url), 'utf8');
const html = source('index.html'), js = source('panel.js'), css = source('panel.css');
test('sidebar links match existing panes and replace About and news with activity', () => {
  const pages = [...html.matchAll(/data-page="([^"]+)"/g)].map(m=>m[1]);
  assert.ok(pages.includes('activity'));
  assert.ok(!pages.includes('about') && !pages.includes('whatsnew'));
  for (const page of pages) {
    assert.ok(html.includes('id="nav-' + page + '"'));
    assert.ok(html.includes('id="pane-' + page + '"'));
  }
  assert.match(js,/activity: activityPage/);
  assert.match(js,/About & diagnostics/);
});
test('home is chat focused; model browser remains on the Models page', () => {
  const home = js.slice(js.indexOf('  function home()'),js.indexOf('  function usageGroup()'));
  assert.match(home,/chatThread\(\)/);
  assert.doesNotMatch(home,/On This PC · Local models|recentList\(\)|rg-hardware/);
  assert.match(js,/t === 'onpc'.*hfControls\(\)/);
});
test('hardware readings are in the header and the grey close button stays rightmost', () => {
  const header = html.slice(html.indexOf('<header'),html.indexOf('</header>'));
  assert.match(header,/id="header-hardware"/);
  assert.match(header,/id="head-close"/);
  assert.match(js,/stats\.replaceChildren\(\.\.\.cells\)/);
  assert.match(css,/#head-close \{[^}]*grid-column:5[^}]*background:#454545/);
  assert.match(css,/#head-close \{ grid-column:4; \}/);
});
test('mascot and appearance are absent but desktop assistance and voice controls remain', () => {
  assert.doesNotMatch(html,/id="nav-appearance"|id="pane-appearance"/);
  assert.doesNotMatch(js,/className: 'rg-robot'|appearance: appearancePage/);
  assert.match(js,/hfControls\(\)/);
  assert.match(js,/live-toggle/);
  const desktop = readFileSync(new URL('../../../desktop.html', import.meta.url),'utf8');
  const dither = readFileSync(new URL('../../../roamies/10-dither.js', import.meta.url),'utf8');
  const host = readFileSync(new URL('../../../roamies/host.js', import.meta.url),'utf8');
  assert.match(desktop,/window\.ROAMGPT_NO_MASCOT = true/);
  assert.match(dither,/ghost: \(\) => !!window\.ROAMGPT_NO_MASCOT/);
  assert.match(dither,/if \(window\.ROAMGPT_NO_MASCOT\) \{ plug\?\.over\?\.\(ctx, env\); return; \}/);
  assert.match(host,/m.kind === 'hands'/);
  assert.match(host,/m.kind === 'voice'/);
  assert.match(host,/id: 'panel'/);
});

test('Windows minimize is left of maximize with matching grey buttons', () => {
  assert.match(js,/controls\.append\(minimize\)[\s\S]*controls\.append\(control\)/);
  assert.match(js,/invoke\('panel_minimize'\)/);
  assert.match(css,/#head-minimize, #head-maximize \{[^}]*background:#454545/);
  assert.match(css,/#head-minimize:hover, #head-maximize:hover/);
});

test('voice orb follows live mode, leaves the messages clear and respects reduced motion', () => {
  assert.ok(js.includes("setAttribute('data-voice-active', String(!!state.liveActive))"));
  assert.match(css, /#pane-home\[data-voice-active="true"\]::after\s*\{[^}]*pointer-events:none/);
  assert.match(css, /prefers-reduced-motion:reduce\)\s*\{\s*#pane-home\[data-voice-active="true"\]::after\s*\{ animation:none/);
});
