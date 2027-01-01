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
