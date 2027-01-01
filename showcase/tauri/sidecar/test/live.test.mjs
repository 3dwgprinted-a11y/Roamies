// Live conversation: what starts and ends it, and what the model is told. Run: npm test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { LIVE_WAIT, liveLine, saysGoodbye, wantsLive } from '../live.mjs';

for (const t of ["Let's talk", "let’s talk about my week", 'Live mode', 'Okay, start a conversation', 'Talk to me', 'can we chat?', "Hey, let's have a chat"]) assert.ok(wantsLive(t), `starts: ${t}`);
for (const t of ['What time is it?', 'Tell me about live music', 'Remind me to talk to Sam', "I'd talk to the bank"]) assert.ok(!wantsLive(t), `doesn't start: ${t}`);

for (const t of ['Bye', 'bye!', 'Okay thanks, bye.', 'Goodbye Jarvis', "That's all for now", 'thanks that’s all', "We're done", 'Stop talking', 'see you later', 'Good night', 'ok cool see ya', 'Bye bye']) assert.ok(saysGoodbye(t), `ends: ${t}`);
for (const t of ['How do I say bye in French?', 'Say goodbye to my mum for me', "That's all I need to know about Rome, what about Paris?", 'Later today remind me', 'Stop the timer', '']) assert.ok(!saysGoodbye(t), `doesn't end: ${t}`);

assert.equal(liveLine(null), '');
assert.equal(liveLine({ on: false }), '');
assert.match(liveLine({ on: true }), /Live conversation: on/);
assert.match(liveLine({ on: true }), /not a report/);
assert.doesNotMatch(liveLine({ on: true }), /goodbye: say/);
assert.match(liveLine({ on: true, ending: true }), /short, warm goodbye/);
assert.ok(LIVE_WAIT >= 3 && LIVE_WAIT <= 15, 'within what the voice helper allows');
// The wiring: what starts it, keeps it listening, and ends it, across the sidecar, the voice bridge and the overlay.
{
  const rd = (f) => fs.readFileSync(new URL(f, import.meta.url), 'utf8');
  const side = rd('../sidekick.mjs'), rust = rd('../../src-tauri/src/voice.rs'), host = rd('../../../roamies/host.js'), agent = rd('../../../roamies/agent.js');
  assert.match(side, /m\.mode === 'wake'\) startLive\('wake'\)/, 'the wake word starts it');
  assert.match(side, /!live\.on && wantsLive\(m\.text\)\) startLive\('asked'\)/, "so does \"let's talk\"");
  assert.match(side, /live\.on && saysGoodbye\(m\.text\)\) live\.ending = true/, 'goodbye ends it after one last reply');
  assert.match(side, /const liveNext = live\.on && !live\.ending && byVoice/, 'it listens again after each spoken reply');
  assert.match(side, /wait: live\.on \? LIVE_WAIT/, 'for the live wait');
  assert.match(side, /endLive\('esc'\)/, 'Esc ends it');
  assert.match(side, /m\.code === 'nothing_heard' && live\.on\) \{ if \(!live\.manual\) endLive\('quiet'\)/, 'silence ends automatic but not button-started conversations');
  assert.match(side, /\$\{liveLine\(live\)\}/, 'the model is told');
  assert.match(side, /if \(notReady\) \{ endLive\('not ready'\)/, 'a request that cannot run ends it');
  assert.match(side, /Date\.now\(\) - live\.last > LIVE_IDLE\) endLive\('idle'\)/, 'and so does a minute of nothing');
  assert.match(side, /if \(live\.manual \|\| busy \|\| voiceBusy \|\| saidPending\) live\.last = Date\.now\(\)/, 'manual chat and ongoing replies do not time out');
  // Exercise the actual start and stop functions with a fake clock and panel; manual mode survives idle time.
  const lifecycle = side.slice(side.indexOf('function startLive(why)'), side.indexOf("// The agents' news waits"));
  let now = 0, tick = null;
  const messages = [], modes = { live: { on: false }, VOICE_OK: true, config: { voice: true },
    voiceReady: () => true, VOICE_ON: () => true, intro: false, liveOK: () => true,
    Date: { now: () => now }, LIVE_IDLE: 60_000, busy: false, voiceBusy: false, saidPending: false,
    setInterval: f => { tick = f; return 1; }, clearInterval: () => {}, logLine: () => {},
    ui: m => messages.push(m), panel: () => {},
    faceVoice: { listening: true, processing: true, playing: true, feel: 'test' }, sendFace: () => {} };
  const controls = vm.runInNewContext(lifecycle + '\n({ startLive, endLive })', modes);
  controls.startLive('panel');
  assert.equal(modes.live.manual, true);
  now += 120_000; tick();
  assert.equal(modes.live.on, true, 'button-started chat stays open during silence');
  controls.endLive('panel');
  assert.equal(modes.live.on, false, 'button stops the live session');
  assert.equal(modes.faceVoice.listening, false);
  assert.equal(modes.faceVoice.processing, false);
  assert.equal(modes.faceVoice.playing, false);
  assert.equal(modes.faceVoice.feel, '');
  controls.startLive('wake');
  assert.equal(modes.live.manual, false);
  now += 120_000; tick();
  assert.equal(modes.live.on, false, 'wake-started chat still expires when idle');
  assert.match(side, /if \(live\.manual\) send\(\{ type: 'listen', wait: LIVE_WAIT \}\); else endLive\('quiet'\);/, 'an idle manual mic listens again');
  const ready = [side.match(/const voiceConfig = [\s\S]*?\n};/)[0], side.match(/const micPick = [\s\S]*?\n}/)[0]].join('\n');
  for (const wakeHeld of [true, false]) {
    const sent = [];
    vm.runInNewContext(`${ready}\nonVoice({ type: 'voice_ready' })`, {
      config: { voice: true, wakeWord: true, wakeName: 'Jarvis', mic: 'USB' }, WAKE_OK: true, VOICE_OK: true,
      NEEDS_MODEL: true, MAC: false, MODEL_DIR: 'model', voiceReady: () => true, notchMode: () => 'off', wakeHeld, send: m => sent.push(m),
      faceVoice: { listening: false, processing: false, playing: false, feel: '' }, sendFace: () => {},
    });
    assert.deepEqual(sent.map(m => m.type), [...(wakeHeld ? ['wake_hold'] : []), 'voice_mic', 'voice_config', 'pill']);
    assert.equal(sent.find(m => m.type === 'voice_mic').id, 'USB');
    const settings = sent.find(m => m.type === 'voice_config');
    assert.ok(settings.enabled && settings.wake && settings.wakeName === 'Jarvis');
  }
  const panel = rd('../../../panel/panel.js');
  assert.match(panel, /toggle\('Live conversation', needs\(v\.wake \? 'Say the wake word/, 'the wake word is offered wherever there is one, not only on a Mac');
  assert.match(rust, /"type": "voice_state", "state": msg\.get\("state"\), "mode": msg\.get\("mode"\)/, 'the bridge passes the listen mode on');
  assert.match(host, /m\.kind === 'live'/, 'the overlay hears about it');
  assert.match(host, /ghost: !!Roamie\.liveSpoken/, 'spoken replies are ghosted');
  assert.match(agent, /const drawBubble = \(ctx, bb\) => \{\s*if \(bb\.ghost\) return;/, 'a ghost bubble is not drawn');
  assert.match(agent, /b\.ghost = b\.kind === 'speech' && !!opts\.ghost/, 'only speech, never a prompt or an error');
}
console.log('live conversation tests: passed');
