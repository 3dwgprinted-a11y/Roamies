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

test('portrait follows microphone, processing, playback, interruption and idle', () => {
  const code = js.slice(js.indexOf('  let faceVoice ='),js.indexOf('  function home()'));
  const face = new Function('state','pending',code + ';return v=>{faceVoice=v;return faceAttributes()}')({},null);
  assert.equal(face({})['data-phase'],'idle');
  assert.equal(face({listening:true})['data-phase'],'listening');
  assert.equal(face({processing:true})['data-phase'],'thinking');
  assert.equal(face({playing:true})['data-phase'],'speaking');
  assert.equal(face({playing:true,listening:true})['data-phase'],'listening');
  for (const [feel,mood] of [['joy','happy'],['cry','sad'],['angry','grumpy'],['curious','curious'],['','calm']])
    assert.equal(face({playing:true,feel})['data-mood'],mood);
  assert.match(js,/className: 'composer' \}, robotFace\(\),\s*el\('form'/);
  assert.ok(css.includes('[data-phase="listening"] { --light:70,170,255;'));
  assert.ok(css.includes('[data-phase="speaking"] { --light:248,251,255;'));
  assert.match(css,/prefers-reduced-motion:reduce\)\s*\{\s*#just-face/);
});
test('portrait follows new messages without replaying the conversation on load', () => {
  const code = js.slice(js.indexOf('  let faceVoice ='),js.indexOf('  function home()'));
  const turn = new Function('state','pending','$','setTimeout','clearTimeout',code +
    ';return (row,first)=>{state.recent=[row];noticeTurn(first);return faceMood}')({},null,()=>null,()=>1,()=>{});
  assert.equal(turn({kind:'reply',at:1,text:'Brilliant!'},true),'calm');
  assert.equal(turn({kind:'ask',at:2,text:'How?'},false),'curious');
  assert.equal(turn({kind:'reply',at:3,text:'Congratulations!'},false),'happy');
  assert.equal(turn({kind:'reply',at:4,text:'😉'},false),'wink');
  assert.equal(turn({kind:'ask',at:5,text:'I feel sad'},false),'sad');
  assert.equal(turn({kind:'ask',at:6,text:'I feel grumpy'},false),'grumpy');
});
test('voice playback sends transitions only and stops polling at silence', () => {
  const host = readFileSync(new URL('../../../roamies/host.js',import.meta.url),'utf8');
  const code = host.slice(host.indexOf('  let faceTick'),host.indexOf('  window.__roamieHost ='));
  const sent = []; let cleared=false,active=true;
  const watch = new Function('Roamie','send','setInterval','clearInterval',code+';return watchFace')(
    {voiceOut:{playing:()=>active, feel:()=> 'joy'}},msg=>sent.push(msg),()=>1,()=>{cleared=true});
  watch(); watch(); active=false; watch();
  assert.deepEqual(sent,[{type:'face_playback',playing:true,feel:'joy'},{type:'face_playback',playing:false,feel:''}]);
  assert.ok(cleared);
});
